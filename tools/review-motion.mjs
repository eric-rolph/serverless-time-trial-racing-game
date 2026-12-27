// Compare the viewer with a second, independent run of the four-car
// simulation. Uses the bundled Caldanche lap, or a local replay for that track.
// node tools/review-motion.mjs [race.json [other-driver.json]]
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Sim, TICK_RATE } from "../worker/public/js/sim.js";
import { OnlineWorld } from "../worker/public/js/online-world.js";
import { compareReviews, replayReview } from "../worker/public/js/online-review.js";
import { RaceReplayRecorder } from "../worker/public/js/replay.js";
import { parseTrackBytes, buildWorldColliders } from "../worker/public/js/world-colliders.js";

const file = name => new URL("../" + name, import.meta.url);
const log = JSON.parse(readFileSync(process.argv[2] ?? file("worker/test/fixtures/club-race-v1.json"), "utf8"));
const module = new WebAssembly.Module(readFileSync(file("assets/practice/ar01.wasm")));
const track = parseTrackBytes(readFileSync(file("assets/tracks/rot-916937/track.bin")));
const barriers = buildWorldColliders(track);

async function grid() {
  const sims = await Promise.all(Array.from({length:log.cars}, () => Sim.instantiate(module)));
  for (const s of sims) {
    s.loadTrack(track.bytes);
    s.registerColliders(barriers);
  }
  return new OnlineWorld(sims, track, log.v);
}

const extraTicks = [];
if (process.argv[3]) {
  const result = compareReviews(log, JSON.parse(readFileSync(process.argv[3], "utf8")));
  assert.equal(result.kind, "match", "Choose matching driver recordings");
  extraTicks.push(...result.marks.map(mark => mark.tick));
}
const viewer = await replayReview(log, await grid(), { extraTicks });
const pool = RaceReplayRecorder.createSamplePool(log.cars), world = await grid();
const marked = new Set(viewer.highlights.map(e => e.tick));
for (const tick of extraTicks) marked.add(tick);
marked.add(0);
marked.add(log.tick);

const passes = viewer.highlights.filter(e => e.kind === "Pass");
for (const e of passes) {
  assert.ok(viewer.hasPoseAt(e.tick));
  assert.ok(e.overlapTicks > 0);
}
console.log("Passes", JSON.stringify(passes));
const contacts = viewer.highlights.filter(e => e.kind === "Contact");
assert.equal(contacts.length, log.incidents.filter(e => e.kind === "Contact").length);
for (const e of contacts) assert.ok(Number.isInteger(e.closingKmh) && e.closingKmh >= 0);
console.log("First contacts", contacts.length, contacts.slice(0, 2));
const phase = d => Math.abs(Math.atan2(Math.sin(d), Math.cos(d))) * 180 / Math.PI;
const old = [], spin = [], steering = [], centre = [];
let samples = 0, exact = 0, controls = 0;
for (let t = 0; t <= log.tick; ++t) {
  if (t) world.step(viewer.inputsAt(t === log.tick && log.reason === "Retirement" ? t - 1 : t));
  const { requested, applied, steering: appliedSteer } = viewer.drivingAt(t);
  assert.equal(viewer.sampleAt(t / TICK_RATE, pool), log.cars);
  for (let i = 0; i < log.cars; ++i) {
    const state = world.states[i], m = viewer.motion[i], q = world.inputs[i];
    if (world.out[i] && state.tick < t) continue;
    assert.equal(Math.round(m.brake * 65535), q.brake);
    assert.equal(Math.round(m.throttle * 65535), q.throttle);
    assert.equal(Math.round(m.steer * 32767), q.steer);
    if (i < 2) {
      assert.equal(applied?.[2*i] ?? requested[i].throttle, q.throttle);
      assert.equal(applied?.[2*i+1] ?? requested[i].brake, q.brake);
      assert.equal(appliedSteer?.[i] ?? requested[i].steer, q.steer);
    } else {
      assert.deepEqual(viewer.aiAt(t, i), { steer: q.steer, throttle: q.throttle, brake: q.brake });
    }
    if (marked.has(t)) {
      assert.ok(viewer.hasPoseAt(t));
      assert.deepEqual(pool[i].pos, state.pos, "Body position at tick " + t);
    }
    ++controls;
    for (let j = 0; j < 4; ++j) {
      const w = m.wheels[j], actual = state.wheels[j];
      const error = phase(w.spin - actual.spin);
      const distance = Math.hypot(w.pos[0]-actual.pos[0], w.pos[1]-actual.pos[1], w.pos[2]-actual.pos[2]);
      if (marked.has(t)) {
        assert.ok(error < .0001 && distance < .00001 && Math.abs(w.steer-actual.steer) < 1e-6, [t,i,j]);
        ++exact;
      }
      // The old pose used the shared recorder's first wheel for all four.
      // Sample every tenth tick to keep the report small.
      if (t % 10 === 0) {
        old.push(phase(pool[i].wSpin - actual.spin));
        spin.push(error);
        steering.push(phase(w.steer - actual.steer));
        centre.push(distance * 1000);
        ++samples;
      }
    }
  }
}
assert.equal(world.stamp(), log.stamp);
function summary(series) {
  series.sort((a,b) => a-b);
  return Object.fromEntries([.5, .95, .99, 1].map(p => ["p" + p*100, +series[Math.ceil(p*series.length)-1].toFixed(4)]));
}
if (!process.argv[2]) {
  assert.ok(summary(spin).p95 < 1, "95th percentile wheel phase exceeds one degree");
  assert.ok(summary(centre).p95 < 3, "95th percentile hub error exceeds 3 mm");
}
console.log(JSON.stringify({ revision: log.v, ticks: log.tick, controls, exact, compared: extraTicks.length, samples, priorSpinDeg: summary(old),
  spinDeg: summary(spin), steerDeg: summary(steering), hubMm: summary(centre) }, null, 2));
