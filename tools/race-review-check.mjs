#!/usr/bin/env node
// Local practice and Chrome only. Run in the shared GPU queue.
// node tools/race-review-check.mjs [optional screenshot directory] [--wet]
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { softwareCheck } from "./practice-browser.mjs";

const wet = process.argv.includes("--wet"), out = process.argv.slice(2).find(arg => arg !== "--wet");
if (out) await mkdir(out, { recursive: true });
const server = spawn(process.execPath, [fileURLToPath(new URL("practice.mjs", import.meta.url)), "--port", "0"],
  { stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
let browser;
try {
  const lines = createInterface({ input: server.stdout });
  const [url] = (await lines[Symbol.asyncIterator]().next()).value?.match(/http:\/\/127\.0\.0\.1:\d+\//) ?? [];
  assert.ok(url, "practice server did not start");
  const args = ["--mute-audio", "--enable-gpu", "--ignore-gpu-blocklist"];
  if (process.platform === "win32") args.push("--use-angle=d3d11");
  const cpu = process.env.APEX_SOFTWARE_GL === "1";
  if (cpu) args.push("--use-angle=swiftshader");
  browser = await chromium.launch({ channel: "chrome", args });
  const page = await browser.newPage({ isMobile: true, hasTouch: true, deviceScaleFactor: 1,
    viewport: { width: 844, height: 390 }, serviceWorkers: "block" });
  const errors = [], $ = id => page.locator("#" + id);
  const shot = async name => { if (out) await page.screenshot({ path: join(out, name + ".png") }); };
  await softwareCheck(page);
  page.setDefaultTimeout(cpu ? 60000 : 25000);
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", msg => { if (msg.type() === "error") errors.push(msg.text().slice(0, 240)); });
  await page.route("**/*", route => {
    const req = route.request();
    if (req.method() !== "GET" || !req.url().startsWith(url)) return route.abort();
    if (req.url().startsWith(url + "house/")) return route.fulfill({ json: null });
    return route.continue();
  });
  try {
    await page.goto(url + "?layout=club" + (wet ? "&surface=wet" : ""), { waitUntil: "commit" });
    await page.waitForFunction(() => window.__sttr && !document.body.classList.contains("loading"), null, { timeout: 150000 });
    // Send an early ruling through the real steward callback, then feed
    // synthetic fixtures to the local recorder until its tail has rolled.
    const personal = await $("gridBest").textContent();
    await page.evaluate(async () => {
      const game = window.__sttr;
      await game.startAIRace();
      // A race is allowed a faster flying lap than the standing-start PB.
      // It must remain in the HUD for this race only.
      game.aiRace.onLapProgress({ type: "lap_complete", lapMs: 61234, lap: 1, nextLap: 2 });
      game.aiRace.onLapProgress({ type: "lap_complete", lapMs: 62500, lap: 2, nextLap: 3 });
    });
    await page.waitForFunction(() => document.getElementById("bestVal").textContent === "1:01.234" &&
      document.getElementById("lastVal").textContent === "1:02.500");
    const radii = () => page.evaluate(() => {
      const { car, scene } = window.__sttr;
      return scene.children.filter(obj => obj.userData?.setTireDirt)
        .map(obj => obj.position.distanceTo(car.position));
    });
    const checkHubs = async () => {
      const hubs = await radii();
      assert.equal(hubs.length, 4);
      assert.ok(hubs.every(r => r > 1.3 && r < 2.1), "hub detached from car");
    };
    await checkHubs();
    const tyres = () => page.evaluate(() => {
      const { scene, car } = window.__sttr, inverse = car.quaternion.clone().invert();
      return scene.children.filter(obj => obj.userData?.setTireDirt).map(hub => {
        const [tread, wall] = hub.getObjectByName("AR-01 / carcass").material;
        const axle = hub.position.clone().set(1, 0, 0).applyQuaternion(hub.quaternion).applyQuaternion(inverse);
        return { finish: [tread.roughness, wall.roughness, tread.normalScale.x, tread.map?.id, tread.normalMap?.id],
          camber: Math.asin(axle.y) * 180 / Math.PI };
      });
    });
    const live = await tyres();
    console.log("Live", wet ? "wet" : "dry", JSON.stringify(live));
    assert.ok(live.every(w => (w.finish[0] < 1) === wet), "wrong live tyre surface");
    const checkFinish = async (stage, replay = true) => {
      const seen = await tyres();
      console.log(stage, JSON.stringify(seen));
      assert.deepEqual(seen.map(w => w.finish), live.map(w => w.finish), stage + " tread and sidewalls");
      if (replay) assert.ok(seen.every((w, i) => w.camber * (i % 2 ? 1 : -1) > .5), stage + " lost upright camber");
    };
    await shot("race-grid");
    const result = await page.evaluate(() => {
      const game = window.__sttr;
      const race = game.aiRace, rec = game.raceReplay;
      // Raw grid snapshots have no hub positions until the first step.
      // Use the same body and wheel pose for every synthetic frame.
      const { camera } = game.info();
      game.sim.step(0, 0, 0, 0);
      const state = structuredClone(game.sim.state()), { pos, quat } = state;
      const p = { pos: [...pos], quat: [...quat], speed: 35, steer: 0.4, gear: 3, rpm: 5600, flags: 34 };
      const base = p.pos[0];
      const pickup = { tread: [.2, .4, .6, .8], dirt: [.8, .6, .4, .2] };
      const fresh = { tread: [0, 0, 0, 0], dirt: [0, 0, 0, 0] };
      const wheelX = state.wheels.map(w => w.pos[0]);
      const input = { throttle: 0, brake: 26214 };
      const rival = race.cars[0];
      rival.gear = 4;
      rival.rpm = 6100;
      rival.throttle = .65;
      rival.brake = .1;
      rival.steerRad = -.21;
      // A reverse selection in an archived clip. Pressure, wheel pose and
      // ghost marks must not come from the idle car parked after the race.
      rec.reset();
      race.playerLap = 1;
      for (let tick = 0; tick <= 30 * 270; tick++) {
        race.raceElapsedMs = tick * (1000 / 30);
        if (tick === 30 * 16) race.stewards.add(race, { reason: "contact", text: "Contact from behind. Five seconds added.", seconds: 5 });
        if (tick === 30 * 32) rec.impact(32, 1, { colliderKind: 1, approachSpeed: 12, flags: 0 });
        if (tick === 30 * 58) race.onIncident({ type: "ai_retired", index: 0, cause: "engine",
          pos: race.cars[0].pos, normal: [0, 1, 0] });
        p.pos[0] = base + (tick > 30 * 120 ? 4 : Math.sin(tick / 30));
        p.gear = tick >= 480 && tick < 500 ? 0 : 3;
        // A tyre change at the marked frame. The replacement set must stay
        // clean even when the archive is played at a different rate.
        p.pickup = tick < 480 ? pickup : fresh;
        p.compound = game.sim.wet ? "W" : tick < 480 ? "H" : "M";
        state.wheels.forEach((w, i) => {
          w.pos[0] = wheelX[i] + p.pos[0] - base;
          w.steer = [.11, .14, 0, 0][i];
          w.compression = .05;
        });
        rec.stepWheels(state);
        rec.recordFrame(tick / 30, p, race.cars, state, game.sim, input, 1.62);
      }
      race.phase = "finished";
      race.onLapProgress({ type: "race_finished", lap: 3, lapMs: 0, red: false, standings: race.getStandings() });
      return { camera, base, start: rec.getStartTime(), code: race.cars[0].code };
    });
    assert.ok(result.start > 150);
    const list = page.locator("#result .stewardList");
    await list.waitFor({ state: "visible" });
    const buttons = list.locator("button");
    assert.deepEqual(await buttons.allTextContents(), ["Replay 0:16", "Replay 0:32", "Replay 0:58"]);
    assert.match(await $("watchRaceReplay").innerText(), /Watch last /);
    await buttons.first().scrollIntoViewIfNeeded();
    await shot("race-decisions");
    await page.evaluate(() => {
      const wheels = window.__sttr.scene.children.filter(obj => obj.userData?.setTireDirt);
      window.rings = [];
      wheels.forEach(({ userData }, i) => {
        const set = userData.setCompound;
        userData.setCompound = compound => { window.rings[i] = compound; set(compound); };
      });
    });
    await buttons.first().tap();
    await $("reviewIncident").tap();
    await page.waitForFunction(() => document.getElementById("playhead").textContent.includes("08.0"));
    assert.ok(await page.locator("#replayGates i.incident").isVisible());
    assert.match(await $("reviewFocus").innerText(), /YOU/);
    assert.ok(await $("reviewBrake").isVisible());
    assert.ok(await $("flagErs").isHidden());
    assert.ok(await $("reviewTelemetry").isHidden());
    assert.equal(await $("revs").textContent(), "8960 RPM"); // 5600 of the physics, shown as the real car turns (rev-display.js)
    const gear = async expected => page.waitForFunction(g => document.getElementById("gear").textContent === g, expected);
    const pedal = async (id, expected) => assert.ok(await $(id).evaluate((el, wanted) =>
      Math.abs(parseFloat(el.style.transform.slice(7)) - wanted) < .001, expected), id + " pressure");
    await gear("R");
    await pedal("braking", .4);
    await pedal("gas", 0);
    const treadAt = async used => {
      await page.waitForFunction(dirty => {
        const { tread, dirt } = window.__sttr.effects.pickup;
        const compound = window.__sttr.sim.wet ? "wet" : dirty ? "hard" : "medium";
        return window.rings.length === 4 && window.rings.every(c => c === compound) &&
          tread.every((v, i) => Math.abs(v - (dirty ? (i + 1) / 5 : 0)) < .001 &&
          Math.abs(dirt[i] - (dirty ? (4 - i) / 5 : 0)) < .001);
      }, used);
      await checkFinish(used ? "Used set" : "Fresh set");
    };
    await treadAt(false);
    await $("stepBack").tap();
    await gear("3");
    await treadAt(true);
    await shot("race-used-tyres");
    await checkHubs();
    await $("stepFwd").tap();
    await gear("R");
    await treadAt(false);
    assert.equal(await $("playRecording").getAttribute("aria-label"), "Play replay");
    const x = await page.evaluate(() => window.__sttr.car.position.x);
    assert.ok(Math.abs(x - result.base - Math.sin(16)) < 0.02, "wrong archived car position");
    await shot("race-decision-paused");
    await $("reviewRate").selectOption("2");
    await $("replaySeek").evaluate(e => {
      e.value = "215";
      e.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await treadAt(true);
    await $("playRecording").tap();
    await page.waitForFunction(() => Number(document.getElementById("replaySeek").value) > 246);
    await treadAt(false);
    await $("reviewIncident").tap();
    await gear("R");
    // The selected player cameras use the actual eye rig in the full model.
    await page.evaluate(() => {
      const ud = window.__sttr.car.userData, place = ud.placeCockpitEye;
      ud.placeCockpitEye = function(...args) {
        place(...args);
        window.lastEye = { height: args[0].position.y, helmet: args[8].isHelmet, fov: args[3] };
      };
    });
    await page.keyboard.press("2");
    await page.waitForFunction(() => window.lastEye?.helmet === false && window.__sttr.scene.userData.apexCockpit);
    await shot("race-cockpit");
    await $("reviewCamera").tap();
    await page.waitForFunction(() => window.lastEye?.helmet === true);
    await $("reviewFocus").tap();
    await page.waitForFunction(() => window.__sttr.info().camera === "tcam" && !window.__sttr.scene.userData.apexCockpit);
    assert.ok((await $("reviewFocus").innerText()).includes(result.code));
    await gear("4");
    await pedal("braking", .1);
    await pedal("gas", .65);
    await $("reviewRate").selectOption(".25");
    await $("stepBack").tap();
    assert.equal(await $("replaySeek").inputValue(), "239");
    await $("stepFwd").tap();
    assert.equal(await $("replaySeek").inputValue(), "240");
    await $("replaySeek").evaluate(e => {
      e.value = e.max;
      e.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await page.keyboard.press("Space");
    await page.waitForFunction(() => Number(document.getElementById("replaySeek").value) < 30);
    await page.keyboard.press("j");
    assert.equal(await $("replaySeek").inputValue(), "240");
    for (const [width, height] of [[390,844],[320,568],[568,320],[667,375],[1121,700],[1280,720]]) {
      await page.setViewportSize({ width, height });
      const problems = await page.evaluate(async () => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const out = [];
        for (const e of document.querySelectorAll("#review :is(button,input,select)")) {
          if (!e.getClientRects().length) continue;
          const r = e.getBoundingClientRect();
          if (r.left < 0 || r.right > innerWidth || r.top < 0 || r.bottom > innerHeight) out.push(e.id + " clipped");
          if (!e.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))) out.push(e.id + " covered");
        }
        return out;
      });
      errors.push(...problems.map(text => width + " " + text));
      if (width === 320 || width === 568) await shot("race-review-" + width);
    }
    await $("leaveReview").tap();
    assert.ok(await buttons.first().evaluate(e => e === document.activeElement));
    assert.deepEqual(await page.evaluate(() => window.rings), Array(4).fill(wet ? "wet" : "soft"));
    await checkFinish("Back to live", false);
    await buttons.nth(1).tap();
    await $("reviewIncident").tap();
    assert.equal(await $("reviewIncident").textContent(), "Incident 0:32");
    assert.match(await $("reviewFocus").innerText(), /YOU/);
    await $("leaveReview").tap();
    await buttons.last().tap();
    assert.ok((await $("reviewFocus").innerText()).includes(result.code));
    await $("reviewIncident").tap();
    await $("leaveReview").tap();
    await page.evaluate(() => { window.rings = []; });
    await $("watchRaceReplay").tap();
    await treadAt(false);
    assert.ok(await $("reviewIncident").isHidden());
    assert.equal(await page.locator("#replayGates i.incident").count(), 0);
    assert.equal(await $("reviewFocus").innerText(), "Auto Cam");
    await $("leaveReview").tap();
    assert.equal(await page.evaluate(() => window.__sttr.info().camera), result.camera);
    assert.ok(await $("reviewBrake").isHidden());
    assert.ok(await page.evaluate(() => !document.body.classList.contains("localReview")));
    assert.ok(await list.isVisible());
    await page.evaluate(() => document.getElementById("returnGrid").click());
    await page.waitForFunction(() => !window.__sttr.info().started);
    await checkFinish("Returned to grid", false);
    assert.equal(await $("gridBest").textContent(), personal);
    assert.notEqual(personal, "1:01.234");
    assert.deepEqual(errors, []);
    console.log("Passed early incident review, reverse shift, archived tread at 2x and on rewind, both pedal traces, archived pose, transport, touch layouts, player eyes, rival focus, tail and exit.");
  } catch (error) {
    await shot("race-review-failed");
    console.error(errors, await page.evaluate(() => ({ state: window.__sttr?.info(), message: document.getElementById("playhead").textContent })));
    throw error;
  }
} finally {
  await browser?.close();
  server.kill();
}
