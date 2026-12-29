// Inspect the actual steering wheel texture, with no wheel plugged in.
// node tools/lock-warning-check.mjs [output-folder]
import { readFile, writeFile } from "node:fs/promises";
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { Sim, TICK_RATE } from "../worker/public/js/sim.js";
import { launch } from "./handling-check.mjs";
import { straightOval } from "./straight-oval.mjs";

const kernel = await WebAssembly.compile(await readFile(new URL("../assets/practice/ar01.wasm", import.meta.url)));
const sim = await Sim.instantiate(kernel);
const { step } = launch(sim, straightOval(), true, 100);
const frames = [];
for (let tick = 1; tick <= TICK_RATE; tick++) {
  const car = step(0, 0, .55);
  frames.push({ timeSec: tick / TICK_RATE, speed: car.speed, rpm: sim.rpm(), gear: sim.gear(),
    tireLoads: car.wheels.map((_, i) => sim.tireLoad(i)),
    wheels: car.wheels.map(w => ({ slipRatio: w.slipRatio, compression: w.compression, backwards: false })) });
  if (car.wheels.slice(0, 2).some(w => w.slipRatio <= -.99)) break;
}
const onset = slip => frames.find(f => f.wheels.slice(0, 2).some(w => w.slipRatio <= -slip))?.timeSec * 1000;
assert.ok(Number.isFinite(onset(.99)), "expected a front lock on the wet 55% stop");
const browser = await chromium.launch({ channel: "chrome", args: ["--disable-gpu", "--mute-audio"] });
try {
  const page = await browser.newPage();
  await page.route("**/*", async r => {
    const url = new URL(r.request().url());
    if (url.origin !== "http://localhost") return r.abort();
    if (url.pathname === "/") return r.fulfill({ contentType: "text/html", body: "<!doctype html>" });
    if (!/^\/(js|vendor)\/[a-zA-Z0-9_./-]+\.js$/.test(url.pathname)) return r.abort();
    const file = new URL("../worker/public" + url.pathname, import.meta.url);
    return r.fulfill({ contentType: "text/javascript", body: await readFile(file) });
  });
  await page.goto("http://localhost/");
  const result = await page.evaluate(async frames => {
    const { buildCar } = await import("/js/car.js");
    let label = "", canvas;
    const orig = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, ...rest) {
      if (this.canvas.width === 512 && this.canvas.height === 256 && x === 383 && y === 217) {
        label = text;
        canvas = this.canvas;
      }
      return orig.call(this, text, x, y, ...rest);
    };
    const car = buildCar(0xed3b31, 1, true, true);
    const samples = [], images = {};
    function present(props) {
      car.userData.updateTelemetry({ cameraMode: "cockpit", wet: true, brake: .55, ...props });
      if (canvas && ["SLIP", "EASE", "LOCKED", "ABS"].includes(label) && !images[label]) images[label] = canvas.toDataURL();
      return label;
    }
    for (const frame of frames) {
      const message = present(frame);
      if (samples.at(-1)?.[1] !== message) samples.push([frame.timeSec * 1000, message]);
    }
    const sample = { ...frames[0], wheels: [{ slipRatio: -.17, backwards: false }, {}, {}, {}],
      tireLoads: [1500, 1500, 2000, 2000] };
    const overrides = [
      { timeSec: 1 }, { timeSec: 1.005, absActive: true }, { timeSec: 1.010 },
      { timeSec: 2, tireLoads: [0, 1500, 2000, 2000] },
      { timeSec: 3, partFlags: 1 << 10 }, { timeSec: 4, brake: 0 },
      { timeSec: 5, yellowFlag: true }, { timeSec: 6, pitLimiter: true },
    ];
    const messages = overrides.map(change => present({ ...sample, ...change }));
    for (const [i, load] of [0, 200, 250, 251].entries()) {
      messages.push(present({ ...sample, timeSec: 7+i, tireLoads: [load,1500,2000,2000],
        wheels: [{ slipRatio: -1, backwards: false }, {}, {}, {}] }));
    }
    return { samples, images, messages };
  }, frames);
  const { samples, messages, images } = result;
  console.log(JSON.stringify({ samples, messages, frontSlipMs: [.055, .11, .12, .35, .99].map(onset) }));
  if (process.argv[2]) {
    for (const [name, data] of Object.entries(images)) await writeFile(
      process.argv[2] + "/wheel-" + name + ".png", Buffer.from(data.split(",")[1], "base64"), { flag: "wx" });
  }
  assert.ok(!samples.some(([, text]) => text === "ABS"));
  assert.equal(samples.find(([, text]) => text === "SLIP")?.[0], onset(.11));
  assert.equal(samples.find(([, text]) => text === "EASE")?.[0], onset(.35));
  assert.equal(samples.find(([, text]) => text === "LOCKED")?.[0], onset(.99));
  assert.deepEqual(messages, ["SLIP", "ABS", "SLIP", "WET", "WET", "WET", "YELLOW", "PIT LIMIT", "WET", "EASE", "EASE", "LOCKED"]);
} finally {
  await browser.close();
}
