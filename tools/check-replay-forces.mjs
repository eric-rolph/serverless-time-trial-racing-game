// From the repo root via the shared queue: node tools/check-replay-forces.mjs
// A short stock-kernel recording without a browser, devices or any saved lap.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { KERNEL } from "../worker/public/js/car-data.js";
import { ReplayTape } from "../worker/public/js/replay.js";
import { Sim } from "../worker/public/js/sim.js";
import { TelemetryHUD } from "../worker/public/js/telemetry.js";

const sha = data => createHash("sha256").update(data).digest("hex");
const read = file => readFileSync(new URL("../assets/" + file, import.meta.url));
const wasm = read("practice/ar01.wasm");
assert.equal(sha(wasm), KERNEL);
const mod = new WebAssembly.Module(wasm);
const viewer = new TelemetryHUD();
const fields = ["latG", "lonG", "peakG", "slipDelta", "slipBalance", "lockup", "preLock"];
for (const wet of [false, true]) {
  const sim = await Sim.instantiate(mod);
  sim.loadTrack(read("tracks/club/track.bin"), wet);
  const n = wet ? 2204 : 2201;
  const ticks = new DataView(new ArrayBuffer(n * 8));
  const tape = new ReplayTape(n, ticks);
  const live = new TelemetryHUD();
  tape.capture(sim, 0, 0);
  live.resetLap(sim.state());
  const snapshots = [fields.map(key => live[key])];
  for (let t = 1; t <= n; t++) {
    const steer = t < 1050 ? 0 : t < 1150 ? 2600 : t < 1300 ? -1800 : 0;
    const throttle = t < 1250 ? 65535 : 0;
    const brake = t > 1320 ? 65535 : 0;
    const at = (t - 1) * 8;
    ticks.setInt16(at, steer, true);
    ticks.setUint16(at + 2, throttle, true);
    ticks.setUint16(at + 4, brake, true);
    const status = sim.step(steer, throttle, brake, 0);
    tape.capture(sim, t, status);
    live.record(sim.state(), t, { steer, throttle, brake }, sim, null, t === n);
    if (t % 4 === 0 || t === n) snapshots.push(fields.map(key => live[key]));
  }
  assert(live.peakG > .1);
  const hash = sim.stateHash(), commands = sha(new Uint8Array(ticks.buffer)), frames = sha(new Uint8Array(tape.data));
  const saved = () => [...fields.map(k => live[k]), live.lastTick, live.lapRowCount, live.completedRowCount,
    ...live.prevVel, ...live.gTrailLat, ...live.gTrailLon, live.head, live.count];
  const paused = saved();
  let before = null;
  for (const tick of [n, 1028, 0, 404]) {
    tape.seek(tick);
    tape.advance(0);
    const view = live.replayPanel(tape, wet);
    if (before) assert.equal(before, view);
    assert.notEqual(view, live);
    assert.equal(view.lastTick, tick);
    assert.deepEqual(saved(), paused);
    before = view;
  }
  live.closeReplay();
  assert.notEqual(live.replayPanel(tape, wet), before);
  live.closeReplay();
  assert.deepEqual(saved(), paused);
  const check = tick => {
    tape.seek(tick);
    tape.advance(0);
    const next = tape.curr.tick, previous = tape.prev.tick, pos = tape.time;
    viewer.syncFromTape(tape, wet);
    const index = tick === n ? snapshots.length - 1 : Math.floor(tick / 4);
    assert.deepEqual(fields.map(key => viewer[key]), snapshots[index], "forces at tick " + tick);
    assert.equal(viewer.gTrailCount, Math.min(index, 45));
    for (let k = 0; k < viewer.gTrailCount; k++) {
      const i = (viewer.gTrailHead + 44 - k) % 45;
      assert.equal(viewer.gTrailLat[i], Math.fround(snapshots[index - k][0]));
      assert.equal(viewer.gTrailLon[i], Math.fround(snapshots[index - k][1]));
    }
    assert.equal(tape.time, pos);
    assert.equal(tape.prev.tick, previous);
    assert.equal(tape.curr.tick, next);
    assert.equal(viewer.syncFromTape(tape, wet), false, "paused");
  };
  for (const t of [n, n - 1, 5, 0, 3, 4, 1220.5, 820, n, 0]) check(t);
  viewer.resetLap();
  for (let t = 0; t <= n; t++) check(t);
  assert.equal(viewer.lapRowCount, 0);
  assert.equal(sim.stateHash(), hash);
  assert.equal(sha(new Uint8Array(ticks.buffer)), commands);
  assert.equal(sha(new Uint8Array(tape.data)), frames);
  console.log(wet ? "Wet" : "Dry", n, "ticks, forces and full trail match");
}
viewer.syncFromTape(null);
assert.equal(viewer.gTrailCount, 0);
assert.equal(viewer.peakG, 0);
