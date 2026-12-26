// Run via the shared queue: node tools/check-ride-readout.mjs
import assert from "node:assert/strict";
import { TelemetryHUD } from "../worker/public/js/telemetry.js";

globalThis.innerWidth = 1280;
globalThis.innerHeight = 800;
const hud = new TelemetryHUD();
const labels = [], bars = [];
const ctx = {
  clearRect() { labels.length = bars.length = 0; },
  fillText(text) { labels.push(text); },
  fillRect(x, y, w, h) { if (w === 4) bars.push({ x, y, h, color: this.fillStyle }); },
  setTransform() {}, beginPath() {}, arc() {}, stroke() {}, fill() {}, moveTo() {}, lineTo() {},
};
const canvas = { getContext: () => ctx };
const loads = [2000, 3000, 2000, 1000];
const sim = {
  tireLoad: i => loads[i], tireTemp: () => 78, tireUtilization: () => .5,
  tireFx: () => 1000, tireFy: () => 200,
};
// The current kernel stores right wheels before left on each axle.
const state = (tick, mm) => ({
  tick, quat: [0, 0, 0, 1],
  wheels: mm.map((m, i) => ({ pos: [i % 2 ? 1 : -1, 0, 0], compression: m / 1000 })),
});
const draw = s => hud.drawTires(canvas, s, sim, false);
draw(state(8, [115, 145, 104, 116]));
assert.deepEqual([1, 4, 7, 10].map(i => bars[i].color), ["#ff4b42", "#ffc15a", "#ff4b42", "#58c7e8"]);
assert.equal(bars[1].h, 28);
assert(Math.abs(bars[2].y - (24 + 28 * 30 / 145)) < 1e-6);
assert(labels.includes("Tyre load 8.0 kN") && labels.includes("Front 63%"));
loads[1] = null;
draw(state(16, [0, 0, 0, 0]));
assert(labels.includes("Tyre load –") && labels.includes("Front –"));
loads.fill(0);
draw(state(24, [0, 0, 0, 0]));
assert(labels.includes("Tyre load 0.0 kN") && labels.includes("Front –"));
// The interpolation endpoint is ahead of playback. Use the same half-way
// switch as the tape's load and temperature channels, even after rewinding.
const tape = {
  ...sim, ticks: new DataView(new ArrayBuffer(12 * 8)), lapTicks: 12,
  prev: state(8, [0, 20, 0, 0]), curr: state(12, [0, 120, 0, 0]),
};
for (const alpha of [.25, .5, .75, 0]) {
  tape.alpha = alpha;
  tape.time = 8 + alpha * 4;
  hud.syncFromTape(tape);
  hud.drawTires(canvas, tape.curr, tape, false);
  assert.equal(bars[1].color, alpha < .5 ? "#58c7e8" : "#ff4b42");
}
console.log("Ride thresholds, wheel sides, load totals and sample selection match");
