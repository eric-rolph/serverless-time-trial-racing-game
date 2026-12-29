import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { straightOval } from "../../tools/straight-oval.mjs";
import { brakeTarget } from "../public/js/brake-reference.js";
import { CAR } from "../public/js/car-data.js";
import { STOCK } from "../public/js/car-setup.js";
import { COMPOUND, FLAG, Sim, STATUS, TICK_RATE as HZ } from "../public/js/sim.js";

const kernel = new WebAssembly.Module(readFileSync(new URL("../../assets/practice/ar01.wasm", import.meta.url)));
const track = straightOval(3000);
const entry = 200 / 3.6, exit = 80 / 3.6;
const speed = s => Math.hypot(s.linVel[0], s.linVel[2]);
const clamp = x => Math.max(0, Math.min(1, x));

// Settle near 200 km/h before the same marker on both surfaces. Grip feedback
// and shifts apply only to the approach. The measured stop uses raw pedals.
function approach(sim) {
  const target = 200.1 / 3.6;
  let s = sim.state(), gas = .45, last = 0, wait = 0;
  for (let tick = 0; s.pos[2] < -650; tick++) {
    assert(tick < 35 * HZ && s.tick === tick, "Unreachable brake marker");
    const v = speed(s), slip = Math.max(s.wheels[2].slipRatio, s.wheels[3].slipRatio);
    gas = v < target - 1.5 ? Math.max(.2, clamp(gas + (slip > .1 ? -.02 : .006)))
      : clamp(gas + .002 * (target - v) - 1.2 * (v - last));
    last = v;
    const shift = --wait <= 0 && sim.gear() < 5 && sim.rpm() > CAR.shiftUpRpm;
    if (shift) wait = .15 * HZ;
    assert.equal(sim.step(0, Math.round(gas * 65535), 0, shift ? FLAG.SHIFT_UP : 0), STATUS.RUNNING);
    s = sim.state();
  }
  return s;
}

async function stop(wet, pedal) {
  const sim = await Sim.instantiate(kernel);
  sim.loadTrack(track, wet);
  sim.setSetup(STOCK);
  sim.setCompound(COMPOUND.MEDIUM);
  sim.setWear(false);
  let s = approach(sim);
  const startTick = s.tick, label = `${wet ? "wet" : "dry"} at ${pedal}`;
  const settled = brakeTarget(pedal);
  assert(Math.abs(speed(s) * 3.6 - 200.1) < .05 && sim.brakePressure() === 0, `Invalid entry for ${label}`);
  const run = [0, 0, 0, 0], longest = [0, 0, 0, 0];
  let travelled = 0, from, to;
  for (let tick = 0; ; tick++) {
    const v = speed(s), pressure = sim.brakePressure();
    assert(tick < 5 * HZ && s.tick === startTick + tick, `Incomplete stop for ${label}`);
    assert(sim.gear() === 5 && Math.abs(s.linVel[0]) < .1, `Invalid gear or lateral speed for ${label}`);
    assert(!tick || (pressure > 0 && pressure <= 1), `Missing pressure for ${label}`);
    if (tick >= HZ / 4 || to !== undefined) assert(Math.abs(pressure - settled) < .002, `Pressure mismatch for ${label}`);
    for (let i = 0; i < 4; i++) {
      const slip = s.wheels[i].slipRatio, rolling = Math.abs(sim.wheelOmega(i)) * CAR.wheelRadius / v;
      assert(Number.isFinite(slip) && Number.isFinite(rolling));
      if (!tick) assert(Math.abs(rolling - 1) < .1, "Wheel already sliding on approach");
      const load = sim.tireLoad(i);
      assert(sim.wheelContact(i) === 1 && sim.tireSurface(i) === 0 && Number.isFinite(load) && load > 250,
        `Lost road contact for ${label}, wheel ${i}`);
      const locked = slip <= -.9 && rolling <= .1;
      run[i] = locked && v <= entry && v >= exit ? run[i] + 1 : 0;
      longest[i] = Math.max(longest[i], run[i]);
    }
    if (to !== undefined) break;

    // Ramp for 120 ms. Integrate horizontal m/s and clip both partial ticks.
    const brake = pedal * Math.min(1, (tick + 1) / (.12 * HZ));
    assert.equal(sim.step(0, 0, Math.round(brake * 65535), 0), STATUS.RUNNING);
    s = sim.state();
    const next = speed(s);
    const at = target => travelled + (v + target) / (2 * HZ) * (v - target) / (v - next);
    if (v > entry && next <= entry) from ??= at(entry);
    if (v > exit && next <= exit) to = at(exit);
    travelled += (v + next) / (2 * HZ);
  }
  assert(to > from && sim.damage(0) === 0, `Invalid crossing for ${label}`);
  return { metres: to - from, locked: longest.map(n => n >= .02 * HZ) };
}

it("locks both fronts with less pedal in rain under unassisted braking from 200 to 80 km/h", async () => {
  async function pair(pedal, dryFront, wetFront) {
    const dry = await stop(false, pedal), wet = await stop(true, pedal);
    expect(wet.metres, `Wet distance at ${pedal}`).toBeGreaterThan(dry.metres);
    expect(dry.locked, `Dry lock at ${pedal}`).toEqual([dryFront, dryFront, false, false]);
    expect(wet.locked, `Wet lock at ${pedal}`).toEqual([wetFront, wetFront, false, false]);
    return { dry: dry.metres, wet: wet.metres };
  }
  await pair(.5, false, false);
  const medium = await pair(.6, false, true);
  const full = await pair(1, true, true);
  expect(full.dry).toBeLessThan(medium.dry);
  expect(full.wet).toBeGreaterThan(medium.wet);
});
