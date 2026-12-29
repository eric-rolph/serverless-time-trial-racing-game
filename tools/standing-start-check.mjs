#!/usr/bin/env node
// Drive the published practice kernel with a simulated calibrated pedal.
// Preserve the exact 400 Hz command stream, including shift ticks, when
// testing what happens if only the layout changes.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { flatOval } from "./car_table.mjs";
import { straightOval } from "./straight-oval.mjs";
import { COMPOUND, Sim, STATUS, TICK_RATE } from "../worker/public/js/sim.js";
import { Input, quantize } from "../worker/public/js/input.js";
import { STOCK } from "../worker/public/js/car-setup.js";
import { parseTrack } from "../worker/public/js/track.js";
import { StandingStart } from "../worker/public/js/standing-start.js";

const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const kernel = readFileSync(new URL("../assets/practice/ar01.wasm", import.meta.url));
const sim = await Sim.instantiate(new WebAssembly.Module(kernel));
const pedal = {
  id: "calibrated-pedals", index: 0, mapping: "standard", timestamp: 1, connected: true,
  axes: [0, 0, 1, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })),
};
function set(key, value) { Object.defineProperty(globalThis, key, { value, configurable: true }); }
set("navigator", { getGamepads: () => [pedal] });
set("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
set("addEventListener", () => {});

const bend = flatOval(3000), straight = straightOval(3000), mirror = bend.slice();
const view = new DataView(mirror.buffer);
for (let i = 0; i < view.getUint32(16, true); i++) {
  // Only centre.x and tangent.x change. No shift of road texture phase.
  for (const offset of [28 + i * 40, 52 + i * 40]) {
    view.setFloat32(offset, -view.getFloat32(offset, true), true);
  }
}

function run(road, wet, level, tape = null) {
  sim.loadTrack(road, wet);
  sim.setCompound(COMPOUND.MEDIUM);
  sim.setSetup(STOCK);
  const input = new Input();
  input.attachSim(sim);
  assert(input.setLevel(level, { device: "wheel" }));
  input.setGearMode(true);
  input.brakeHelp.load(parseTrack(road.buffer), wet);
  input.cal = {
    steer: { id: pedal.id, axis: 0, rest: 0, ext: -1 },
    brake: { id: pedal.id, axis: 1, rest: 0, ext: 1 },
    throttle: { id: pedal.id, axis: 2, rest: 0, ext: 1 },
  };
  const trace = new StandingStart(), commands = tape ?? [];
  let state = sim.state(), contact = null, peakYawDegS = 0, at100 = null;
  for (let k = 0; k < (tape ? tape.length : 10 * TICK_RATE); k++) {
    if (!tape) {
      pedal.timestamp++;
      const raw = input.sample(1 / TICK_RATE, state);
      assert.equal(raw.source, "analog");
      commands.push(quantize(raw));
    }
    const q = commands[k];
    assert(q.steer === 0 && q.brake === 0);
    const status = sim.step(q.steer, q.throttle, q.brake, q.flags);
    assert.equal(status & (STATUS.ERROR | STATUS.LAP_INVALID | STATUS.LIMITS | STATUS.OFF_TRACK), 0);
    state = sim.state();
    trace.step(sim, state, q);
    peakYawDegS = Math.max(peakYawDegS, Math.abs(state.angVel[1]) * 180 / Math.PI);
    if (!contact && sim.tireLoad(2) > 0 && sim.tireLoad(3) > 0) {
      contact = { tick: state.tick, rightMinusLeftFxN: sim.tireFx(2) - sim.tireFx(3) };
    }
    if (state.speed * 3.6 >= 100 && at100 === null) {
      at100 = { tick: state.tick, leftM: state.pos[0] };
      if (!tape) break;
    }
  }
  assert(contact);
  const result = { at100, peakYawDegS, contact, endLeftM: state.pos[0], endKmh: state.speed * 3.6,
    start: trace.report(), commands: sha(JSON.stringify(commands)), final: sim.stateHash().toString(16) };
  return { result, commands };
}

const runs = [];
for (const wet of [false, true]) for (const level of ["pro", "normal"]) {
  const old = run(bend, wet, level);
  const original = old.result;
  const reflected = run(mirror, wet, level, old.commands).result;
  const moved = run(straight, wet, level, old.commands).result;
  const fresh = run(straight, wet, level);
  const centre = fresh.result;
  assert.deepEqual(original, run(bend, wet, level, old.commands).result);
  assert.deepEqual(centre, run(straight, wet, level, fresh.commands).result);
  assert.equal(reflected.commands, original.commands);
  assert.equal(moved.commands, original.commands);
  assert.ok(centre.at100 && original.at100);
  assert(Math.abs(centre.at100.leftM) < .01, "Drift on neutral surface");
  assert(Math.abs(moved.endLeftM) < .01, "Drift with identical commands on neutral surface");
  assert(Math.abs(reflected.endLeftM + original.endLeftM) < .01, "Drift failed to reflect with geometry");
  assert.equal(centre.at100.tick * 1000 / TICK_RATE, centre.start.greenTo100Ms);
  runs.push({ wet, level, original, reflected, moved, centre });
  console.log(wet ? "wet" : "dry", level, "x at same tick (m)",
    [original, reflected, moved].map(r => r.endLeftM.toFixed(5)).join(" / "));
}
if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify({
  kernel: sha(kernel), bend: sha(bend), mirror: sha(mirror), straight: sha(straight), runs,
}, null, 2) + "\n", { flag: "wx" });
