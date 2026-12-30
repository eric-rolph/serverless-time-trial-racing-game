#!/usr/bin/env node
// Every control of the cockpit tried once in a running game, with a picture before and after.
//   node tools/cockpit-controls.mjs <new folder> [--only pages|drive|comfort|garage|pad|trial] [--size 1920x1080] [--light night] [--game <checkout>]
// pages: all six pages of the wheel's display on the straight and under braking, turned with the key. drive: boost, wings, limiter, stop,
// gears, radio, launch, reverse. comfort: seat, mirror, screen. garage: brake balance, wings, final drive, driving help.
// trial: practice point, reverse. pad: the page and the limiter with a controller, and the page with a button of a wheel (both imitated).
// garage and trial each need a run of their own. Full pictures as the player sees them, and the wheel cut out of them at its own size (-wheel). Offline practice only.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { drivePractice } from "./drive-club.mjs";

const [out, ...args] = process.argv.slice(2);
assert.ok(out && !out.startsWith("--"), "Pass an output folder");
const option = name => args.includes(name) ? args[args.indexOf(name) + 1] : null;
const only = option("--only")?.split(","), wants = part => !only || only.includes(part);
const [width, height] = (option("--size") ?? "1920x1080").split("x").map(Number);
await mkdir(out, { recursive: true });
const here = option("--game") ? join(resolve(option("--game")), "tools") : fileURLToPath(new URL(".", import.meta.url));
const layout = "rot-916937", root = resolve(here, "..");
const server = spawn(process.execPath, [join(here, "practice.mjs"), "--port", "0", "--track", join(root, "assets/tracks", layout, "track.bin")],
  { stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
const url = await new Promise((done, fail) => {
  createInterface({ input: server.stdout }).on("line", line => { const m = line.match(/http:\/\/127\.0\.0\.1:\d+\//); if (m) done(m[0]); });
  server.once("exit", code => fail(Error("Practice server stopped with " + code)));
});
const flags = ["--mute-audio", "--enable-gpu", "--ignore-gpu-blocklist"];
if (process.platform === "win32") flags.push("--use-angle=d3d11");
const browser = await chromium.launch({ channel: "chrome", args: flags });
const issues = [], report = [];
try {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1, serviceWorkers: "block" });
  page.setDefaultTimeout(120000);
  page.on("pageerror", e => issues.push(e.message));
  await page.route("**/*", route => {
    const req = route.request();
    return req.url().startsWith(url) && req.method() === "GET" && !/\/api\/(?:session|submit)/.test(req.url()) ? route.continue() : route.abort();
  });
  await page.addInitScript(() => {
    localStorage.setItem("sttr-picture", "high");
    localStorage.setItem("sttr-resolution", "100");
    localStorage.setItem("sttr-seat", "cockpit");
    // An idle controller and the class of raw devices, for the part with pad and wheel
    window.testPad = { id: "Practice (STANDARD GAMEPAD)", index: 0, connected: false, mapping: "standard", timestamp: 1, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ value: 0, pressed: false, touched: false })) };
    Object.defineProperty(navigator, "getGamepads", { configurable: true, value: () => [testPad] });
    window.HIDDevice = class extends EventTarget {};
    localStorage.setItem("sttr-race-settings", JSON.stringify({ gridSize: 8, laps: 5, chosenSlot: 8, placementMode: "choose", skillMode: "club" }));
  });
  await page.goto(url + "?surface=dry", { waitUntil: "commit" });
  await page.waitForFunction(() => window.__sttr && !document.body.classList.contains("loading"));
  // The page runs by hand from here on: a picture takes longer than a flash lasts
  const freeze = async () => {
    await page.evaluate(light => {
      const clock = window.clock = { now: performance.now() };
      window.requestAnimationFrame = () => 0;
      performance.now = () => clock.now;
      __sttr.setLighting(light);
    }, option("--light") ?? "overcast");
    await run(100);
  };
  const run = (ms, step = 25) => page.evaluate(([ms, step]) => { for (let t = 0; t < ms; t += step) { clock.now += step; __sttr.renderOnce(step); } }, [ms, step]);
  const shot = async name => {
    const { image, at, facts } = await page.evaluate(() => {
      const g = __sttr;
      clock.now += 16;
      g.renderOnce(16);
      const cv = g.postFx.renderer.domElement, sim = g.sim, box = { x: 0, y: 0 };
      const image = cv.toDataURL("image/jpeg", .95), wheel = g.car.getObjectByName("AR-01 / virtual wheel"), v = g.car.position.clone();
      wheel.getWorldPosition(v).project(g.postFx.camera);
      box.x = (v.x * .5 + .5) * cv.width; box.y = (-v.y * .5 + .5) * cv.height;
      return { image, at: box, facts: { page: g.mfdPage, kmh: Math.round(sim.state().speed * 3.6), gear: sim.gear(), energy: +sim.energy().toFixed(3),
        boost: +sim.boost().toFixed(2), wings: +sim.drsOpen().toFixed(2), limiter: g.pitMgr.limiterActive, box: g.pitMgr.boxRequested } };
    });
    await writeFile(join(out, name + ".jpg"), Buffer.from(image.split(",")[1], "base64"));
    // The wheel at its own size
    const cut = await page.evaluate(async ([image, at]) => {
      const img = await createImageBitmap(await (await fetch(image)).blob()), w = Math.round(img.width * .34), h = Math.round(w * .62), cv = new OffscreenCanvas(w, h);
      cv.getContext("2d").drawImage(img, Math.round(at.x - w / 2), Math.round(at.y - h * .52), w, h, 0, 0, w, h);
      const bytes = new Uint8Array(await (await cv.convertToBlob({ type: "image/jpeg", quality: .95 })).arrayBuffer());
      let s = ""; for (const b of bytes) s += String.fromCharCode(b); return btoa(s);
    }, [image, at]);
    await writeFile(join(out, name + "-wheel.jpg"), Buffer.from(cut, "base64"));
    report.push({ name, ...facts });
    console.log(name, JSON.stringify(facts));
  };
  /** One control: picture, press, the flash at .3 s, and what the page says afterwards. */
  const tryOut = async (name, press, after = 1100) => {
    await run(1100);
    await shot(name + "-1-before");
    await press();
    await run(125);
    await shot(name + "-2-pressed");
    await run(200);
    await shot(name + "-3-confirmed");
    if (after) { await run(after); await shot(name + "-4-after"); }
  };
  const key = async (code, up = true) => { await page.keyboard.down(code); if (up) await page.keyboard.up(code); };

  const until = async (what, seconds = 90, step = .5) => {
    for (let t = 0; t < seconds; t += step) {
      if (await page.evaluate(`(() => { const g = __sttr, sim = g.sim, i = g.info(); return ${what}; })()`)) return true;
      await run(step * 1000);
    }
    console.log("Not reached:", what);
    return false;
  };
  const start = async () => {
    await page.evaluate(() => __sttr.setCamera("cockpit"));
    // The test's driver steers, brakes and shifts; boost, wings and reverse are left to the keys that are really pressed
    await page.evaluate(() => {
      if (window.held) return;
      const g = __sttr, held = window.held = new Set(), set = g.setInputOverride;
      addEventListener("keydown", e => held.add(e.code), true);
      addEventListener("keyup", e => held.delete(e.code), true);
      g.setInputOverride = drive => set(drive && (state => ({ ...drive(state), boost: held.has("KeyX"), drs: held.has("KeyF"), ...(window.halt && { throttle: 0, brake: state.speed > .3 ? 1 : 0, steer: 0, shiftDown: held.has("KeyQ") }) })));
    });
    await drivePractice(page, layout);
  };
  const racing = ["pages", "drive", "comfort", "pad"].some(wants);
  if (racing) {
    await page.evaluate(() => __sttr.startAIRace());
    await page.waitForFunction(() => __sttr.info().started);
    await freeze();
    await start();
    await run(300);
    if (wants("drive")) {
      await until("g.car.getObjectByName('AR-01 / left clutch paddle').rotation.y > .05", 12);
      await shot("launch-1-revs");
    }
    await until("i.countdownMs <= 0 && g.aiRace.phase === 'racing' && i.speed > 38", 60);
  }
  if (wants("pages")) for (let k = 0; k < 6; k++) {
    // The second round of the pages is taken where the brakes work
    if (k) { await key("KeyN"); await run(150); await shot(`page-${k + 1}-turned`); }
    await run(1000);
    if (k === 2) { await key("KeyX", false); await until("sim.boost() > .5", 40); await run(900); await shot("page-3-boost"); await page.keyboard.up("KeyX"); await until("sim.brakePressure() > .4 && i.speed > 20", 60); await run(100); }
    if (k === 3) { await until("sim.brakePressure() > .4 && i.speed > 20", 60); await run(300); }
    await shot(`page-${k + 1}`);
    if (k === 5) await key("KeyN");
  }
  if (wants("drive")) {
    await until("i.speed > 45 && sim.brakePressure() < .05 && Math.abs(sim.state().wheels[0].steer) < .03", 60);
    await tryOut("boost", async () => { await key("KeyX", false); await until("sim.boost() > .02", 20, .05); });
    await page.keyboard.up("KeyX");
    await run(1100);
    await shot("wings-1-before");
    await key("KeyF", false);
    await until("sim.drsOpen() > .5", 90, .05);
    await run(150);
    await shot("wings-2-pressed");
    await run(1000);
    await shot("wings-3-after");
    await page.keyboard.up("KeyF");
    await tryOut("limiter", () => key("KeyK"));
    await tryOut("limiter-off", () => key("KeyK"), 0);
    await tryOut("stop", () => key("KeyY"));
    await tryOut("stop-tyre", () => key("KeyY"), 0);
    await run(4000);
    await tryOut("stop-off", () => key("KeyY"), 0);
    await tryOut("gears", () => key("KeyG"), 0);
    await key("KeyG");
    await tryOut("radio", () => key("F3"), 0);
  }
  if (wants("comfort")) {
    await tryOut("mirror", () => key("KeyV"));
    await key("KeyV");
    await tryOut("screen", () => key("KeyU"));
    await key("KeyU"); await key("KeyU");
    await tryOut("seat", async () => { await page.keyboard.down("Alt"); for (let k = 0; k < 4; k++) await key("ArrowUp"); await page.keyboard.up("Alt"); });
    await page.keyboard.down("Alt"); for (let k = 0; k < 4; k++) await key("ArrowDown"); await page.keyboard.up("Alt");
  }
  if (wants("pad")) {
    // Away from the pits: beyond their exit the limiter lets go by itself
    await until("i.lapProgress > .3 && i.lapProgress < .8", 90);
    await page.evaluate(() => { window.halt = true; });
    await until("i.speed < .3", 30);
    await page.evaluate(() => { testPad.buttons[6] = { pressed: true, value: 1, touched: true }; __sttr.setInputOverride(null); }); // from here on the game reads its own devices, foot on the brake
    const pad = (k, down) => page.evaluate(([k, down]) => { Object.assign(testPad.buttons[k], { pressed: down, value: +down }); testPad.timestamp = performance.now(); }, [k, down]);
    await page.evaluate(() => { testPad.connected = true; });
    const push = k => async () => { await pad(k, true); await run(50); await pad(k, false); };
    await run(200);
    await tryOut("pad-page", push(15), 0);
    await tryOut("pad-limiter", push(13), 0);
    await push(13)();
    await page.evaluate(async () => {
      const wheel = window.testWheel = Object.assign(new HIDDevice(), { opened: true, productName: "Imitated wheel", collections: [], vendorId: 0, productId: 0 });
      wheel.addEventListener = (_, tell) => { wheel.tell = tell; };
      await __sttr.registerHidDevice(wheel);
      wheel.press = down => wheel.tell({ isTrusted: true, device: wheel, reportId: 1, data: new DataView(Uint8Array.of(down ? 4 : 0).buffer) });
      wheel.press(false);
      __sttr.input.cal = { page: { id: "WebHID Imitated wheel", reportId: 1, byte: 0, bit: 2 } };
    });
    await tryOut("wheel-page", async () => { await page.evaluate(() => testWheel.press(true)); await run(50); await page.evaluate(() => testWheel.press(false)); }, 0);
  }
  if (wants("trial")) {
    // A lap alone: practice point, reverse at rest, the pages without rivals
    if (racing) throw Error("Take the part trial by itself");
    await page.evaluate(() => document.getElementById("pcFree").click()); // free running: the only place for a practice point
    await page.waitForFunction(() => __sttr.info().started);
    await freeze();
    await start();
    await until("i.countdownMs <= 0 && i.speed > 40", 60);
    await tryOut("mark", () => key("KeyJ"), 0);
    for (let k = 0; k < 4; k++) await key("KeyN");
    await run(1100);
    await shot("page-5-alone");
    await key("KeyN"); await key("KeyN");
    await page.evaluate(() => { window.halt = true; });
    await until("i.speed < .3", 30);
    await until("sim.gear() === 1", 5);
    await tryOut("reverse", async () => { for (let k = 0; k < 8 && await page.evaluate(() => __sttr.sim.gear() > 0); k++) { await key("KeyQ", false); await run(200); await page.keyboard.up("KeyQ"); await run(200); } }, 0);
  }
  if (wants("garage")) {
    // Brake balance, wings and final drive are set before a start; the driving help can change on the way
    if (racing || wants("trial")) throw Error("Take the part garage by itself");
    const set = values => page.evaluate(values => { for (const [id, value] of Object.entries(values)) { const f = document.getElementById(id); f.value = value; f.dispatchEvent(new Event("input", { bubbles: true })); } }, values);
    const go = async () => { await page.evaluate(() => __sttr.reset({ countdownMs: 500 })); await page.evaluate(() => __sttr.setCamera("cockpit")); await run(2500); };
    await set({ carBias: 0, carWing: 0, carGearing: 0 });
    await page.evaluate(() => { __sttr.input.setLevel("normal"); });
    await freeze();
    await go();
    for (let k = 0; k < 3; k++) await key("KeyN");
    await run(1100);
    await shot("garage-1-stock");
    await set({ carBias: 2, carWing: -2, carGearing: 3 });
    await go();
    await shot("garage-2-changed");
    await set({ carBias: 0, carWing: 0, carGearing: 0 });
    await tryOut("help", () => page.evaluate(() => { __sttr.input.setLevel("pro"); }), 0);
  }
  await writeFile(join(out, `report${only ? "-" + only.join("-") : ""}.json`), JSON.stringify({ width, height, issues, report }, null, 2));
  if (issues.length) console.log("Page problems", [...new Set(issues)]);
} finally {
  await browser.close();
  server.kill();
}
