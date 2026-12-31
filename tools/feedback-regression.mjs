// Two parts. The first drives one lap without a browser and compares what the
// wheel, the pad motors and the driver's head get with the car of the first
// season: node tools/feedback-regression.mjs lap
// The second needs local practice on 8788 (or the port given). No real device
// is opened.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { FanatecFFB } from "../worker/public/js/ffb.js";
import { CarSignals, GamepadHaptics, RoadSample, receivers } from "../worker/public/js/haptics.js";
import { CockpitFeel } from "../worker/public/js/cockpit-feel.js";
import { guideLap, guidePace } from "../worker/public/js/guide-lap.js";
import { Sim } from "../worker/public/js/sim.js";
import { parseTrack } from "../worker/public/js/track.js";

// Peaks of the first season's car, which weighed 1,350 kg, over the same lap as
// fast as the same driver could take it: 0..1 for motors, metres for the head.
// Head peak went from 0.019 to 0.010 m on 31 December 2026 on purpose: the view from the seat is calm (cockpit-feel.js).
// Head peak rose from 0.017 to 0.019 m after the tauter roll/heave tuning
// raised peak lateral acceleration (car-data.js LATERAL.dry 40.47 -> 40.94 m/s²).
const BEFORE = { wheel: 0.82, low: 0.23, high: 0.655, head: 0.010 };

async function lap() {
  const root = new URL("../", import.meta.url);
  const bytes = async (path) => Uint8Array.from(await readFile(new URL(path, root)));
  const track = parseTrack((await bytes("assets/tracks/gp/track.bin")).buffer);
  const sim = await Sim.instantiate(new WebAssembly.Module(await bytes("assets/practice/ar01.wasm")));
  // The lap runs faster than real time, so the clock comes from the simulation.
  let ms = 0;
  const realNow = performance.now, realTimeout = globalThis.setTimeout;
  performance.now = () => ms;
  globalThis.setTimeout = (f, wait, ...a) => wait ? 0 : realTimeout(f, 0, ...a);
  const sent = [];
  const wheel = new FanatecFFB({ collections: [], async sendReport(id, b) { sent.push((b[2] | b[3] << 8) - 32768); }, async close() {} });
  const pad = { connected: true, id: "pad", mapping: "standard", vibrationActuator: { async playEffect() {}, async reset() {} } };
  const motors = new GamepadHaptics(), road = new RoadSample(), head = new CockpitFeel(), signals = new CarSignals();
  const heard = [], play = motors.signal.bind(motors);
  motors.signal = (name) => { heard.push(name); play(name); };
  const peak = { wheel: 0, low: 0, high: 0, head: 0 }, corner = [[], [], []], hints = {}, loads = road.loads, use = [0, 0, 0, 0];
  let kerb = 0, gear = 1, latG = 0;
  const step = sim.step.bind(sim);
  sim.step = (...input) => {
    const status = step(...input), s = sim.state();
    ms += 2.5;
    const now = sim.gear(), partFlags = sim.partFlags();
    road.sample(s, sim, motors, now !== gear ? 1 : 0);
    for (let i = 0; i < 4; i++) use[i] = road.mask & (1 << i) ? sim.tireUtilization(i) : 0;
    kerb += (Math.max(-1, Math.min(1, (road.rate[1] - road.rate[0]) * 0.14)) - kerb) * 0.25;
    const fade = Math.min(1, Math.max(0, (s.speed - 1.5) / 3));
    const brake = input[2] / 65535, steer = input[0] / 32767;
    const lock = brake > 0.2 && s.speed > 6 ? Math.max(0, Math.min(1, (-Math.min(road.ratio[0], road.ratio[1]) - 0.13) / 0.24)) : 0;
    Object.assign(hints, { kerbDelta: kerb * fade, speedMps: s.speed, steer, rawSteer: steer, yawRate: s.angVel[1], frontUtil: (use[0] + use[1]) / 2, shiftDir: Math.sign(now - gear), bumpstop: road.stop, frontLock: lock });
    wheel.sample(sim.ffbTorque() * fade, 1 / 400, hints);
    wheel.flush();
    wheel.pending = 0;
    gear = now;
    signals.step(s, sim, brake, ms);
    if (s.speed > 5) {
      const g = Math.abs(s.angVel[1] * s.speed) / 9.81, kmh = s.speed * 3.6;
      peak.wheel = Math.max(peak.wheel, Math.abs(wheel.command));
      if (g > 1 && kmh > 50) corner[kmh > 200 ? 2 : kmh > 100 ? 1 : 0].push(Math.abs(wheel.command));
    }
    if (s.tick % 7 === 0) {
      latG += (s.angVel[1] * s.speed / 9.81 - latG) * 0.3;
      motors.update({ pads: [pad], state: s, gear, dtSec: 0.0175, brake, throttle: input[1] / 65535, rpm: sim.rpm(), tireLoads: loads, partFlags, tireUtil: use, manualShift: false, nowMs: ms });
      peak.low = Math.max(peak.low, motors.activeStrong);
      peak.high = Math.max(peak.high, motors.activeWeak);
      peak.head = Math.max(peak.head, Math.abs(head.step({ dtSec: 0.0175, wheels: s.wheels, speed: s.speed, latG, steer, gear, rpm: sim.rpm() }).headX));
    }
    return status;
  };
  try {
    const pace = guidePace(false), quick = 1.45;
    const best = await guideLap(sim, track, { lateral: pace.lateral * quick, braking: pace.braking * quick });
    assert.ok(best);
    console.log("lap", (sim.state().tick / 400).toFixed(1), "s, peaks", Object.entries(peak).map(([k, v]) => `${k} ${v.toFixed(3)} (${BEFORE[k]})`).join(", "));
    for (const [k, v] of Object.entries(peak)) assert.ok(Math.abs(v / BEFORE[k] - 1) <= 0.1, `${k}: ${v.toFixed(3)} against ${BEFORE[k]}`);
    assert.equal(wheel.saturatedSec, 0, "the wheel output flattened");
    const weight = corner.map((a) => a.sort((x, y) => x - y)[a.length >> 1]);
    console.log("typical corner at 50, 100 and 200 km/h:", weight.map((x) => x.toFixed(2)).join(", "));
    assert.ok(weight[0] < weight[1] && weight[1] < weight[2], "the wheel must get heavier with speed");
    // Finish and pause: the game asks for zero, and nothing may follow.
    wheel.neutral();
    motors.stop();
    assert.equal(sent.at(-1), 0);
    assert.equal(motors.activeStrong + motors.activeWeak, 0);
    // A crash: full throttle, straight on. The wheel may kick but never past its
    // end, and it is quiet once the car stands.
    sim.reset();
    let hit = 0;
    for (let i = 0; i < 400 * 40; i++) {
      const v = sim.state().speed;
      sim.step(0, i < 400 * 20 ? 65535 : 0, i < 400 * 20 ? 0 : 65535, 0);
      if (v - sim.state().speed > 0.5) hit = Math.max(hit, v);
    }
    assert.ok(hit > 10, "the car never hit anything");
    assert.ok(sent.every((v) => Math.abs(v) <= 32767));
    assert.ok(sim.state().speed < 0.5 && Math.abs(wheel.command) < 0.01, `at rest ${wheel.command}`);
    console.log("crash at", (hit * 3.6).toFixed(0), "km/h, at rest again", wheel.command.toFixed(3), "| signals of the lap:", heard.join(" ") || "none");
    await wheel.stop();
    assert.equal(receivers.wheel, null);
  } finally {
    performance.now = realNow;
    globalThis.setTimeout = realTimeout;
  }
}
await lap();
if (process.argv[2] === "lap") process.exit(0);

const { chromium } = await import("playwright");
const port = Number(process.argv[2] ?? 8788);
assert.ok(Number.isInteger(port) && port > 0 && port < 65536);
const browser = await chromium.launch({channel:"chrome",args:["--enable-gpu","--ignore-gpu-blocklist"]});
try {
  const page = await browser.newPage({viewport:{width:1440,height:900}});
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", msg => { if (msg.type() === "error") errors.push(msg.text().slice(0, 300)); });
  await page.addInitScript(() => {
    const writes = window.writes = [];
    const device = Object.assign(new EventTarget(), {
      productName:"Test wheel", collections:[{outputReports:[{reportId:9}]}], opened:false,
      async open() { this.opened = true; }, async close() { this.opened = false; },
      async sendReport(id,b) { writes.push([b[0],(b[2]|b[3]<<8)-32768]); },
    });
    const fake = Object.assign(new EventTarget(), {getDevices:async()=>[], requestDevice:async()=>[device]});
    Object.defineProperty(navigator,"hid",{value:fake,configurable:false});
    window.mockWheel = fake;
    window.unplug = () => fake.dispatchEvent(Object.assign(new Event("disconnect"),{device}));
  });
  await page.goto("http://127.0.0.1:" + port);
  await page.waitForFunction(()=>window.__sttr, null, {timeout:120000});
  assert.ok(await page.evaluate(()=>!!window.mockWheel && navigator.hid===window.mockWheel));
  // Half of the settings stand under More, which is closed at first.
  await page.evaluate(()=>{ for (const more of document.querySelectorAll(".moreRows")) more.open = true; });
  const drive = () => page.evaluate(async()=>{
    const app = window.__sttr;
    app.setInputOverride(s=>({steer:s.tick<650 ? .04 : -.04,throttle:.85,brake:0}));
    await app.reset({countdownMs:0});
    for (let i=0; i<10; i++) app.advance(220);
  });
  await drive();
  await page.keyboard.press("i");
  await page.click("#feedbackTab");
  const ticks = await page.evaluate(()=>window.__sttr.info().ticks);
  assert.ok(ticks>=880);
  assert.deepEqual(await page.evaluate(()=>window.writes),[]);
  const [download] = await Promise.all([page.waitForEvent("download"),page.click("#saveRack")]);
  const csv = (await readFile(await download.path(),"utf8")).trim().split("\n");
  assert.equal(csv.length,ticks+1);
  assert.equal(csv[0],"tick,time_s,speed_m_s,steer_wheel_deg,rack_nm");
  const rows = csv.slice(1).map(r=>r.split(",").map(Number));
  assert.ok(rows.every(([n,t,v,steer,nm],i)=>n===i+1 && t===n/400 && [v,steer,nm].every(Number.isFinite)));
  assert.ok(rows.some(r=>r[4]>1) && rows.some(r=>r[4]<-1));
  await page.locator("#ffbGain").fill("0");
  await page.locator("#ffbScale").fill("32");
  await page.click("#ffbConnect");
  await page.waitForFunction(()=>document.querySelector("#ffbMsg").textContent.includes("connected."));
  await page.locator("#ffbGain").fill(".4");
  await page.click("#dismiss");
  await page.waitForFunction(()=>window.writes.some(([slot,v])=>slot===17 && Math.abs(v)>100));
  await page.keyboard.press("i");
  await page.waitForFunction(()=>document.querySelector("#ffbPeak").value!=="—");
  // Keyboard-only mode must release an already armed base and keep it
  // quiet across active steering ticks without clearing its binding.
  await page.click("#assistsTab");
  await page.check("#keyboardOnly");
  const [beforeKeys, count] = await page.evaluate(()=>[window.__sttr.info().ticks, window.writes.length]);
  assert.deepEqual(await page.evaluate(()=>window.writes.at(-1)),[17,0]);
  await page.click("#dismiss");
  await page.waitForFunction(n=>window.__sttr.info().ticks > n+60, beforeKeys);
  assert.ok(await page.evaluate(n=>window.writes.slice(n).every(([slot,v])=>slot!==17 || v===0), count));
  await page.keyboard.press("i");
  await page.uncheck("#keyboardOnly");
  await page.click("#feedbackTab");
  // The setup close event can arrive after the pause opens.
  const stopped = await page.evaluate(()=>{
    document.getElementById("dismiss").click();
    document.getElementById("pause").click();
    return window.__sttr.info().ticks;
  });
  await page.waitForSelector("#menu");
  await page.waitForTimeout(250);
  assert.equal(await page.evaluate(()=>window.__sttr.info().ticks),stopped);
  assert.deepEqual(await page.evaluate(()=>window.writes.at(-1)),[17,0]);
  await page.click("#resume");
  await page.waitForFunction(()=>window.writes.at(-1)[1]!==0);
  await page.evaluate(()=>window.unplug());
  await page.waitForSelector("#menu");
  const reports = await page.evaluate(()=>window.writes.slice(-2));
  assert.deepEqual(reports[0],[17,0]);
  assert.equal(reports[1][0],19);
  assert.deepEqual(errors,[]);
  console.log("400 Hz CSV, signal reversal, keyboard override, mock wheel, pause, resume and disconnect passed");
} finally { await browser.close(); }
