// Synthetic race events sent to a real bundled grid in a disposable browser.
// The test exercises the handlers and file download, without driving a timed
// human lap. A fresh context and GET-only network isolate actual player data.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";

const target = process.argv[2], output = process.argv[3];
const stopped = process.argv.includes("--red");
const drive = process.argv.includes("--drive");
assert.ok(/^\d+$/.test(target) || target === "--live");
const base = target === "--live" ? "https://sttr-referee.ericrolph.workers.dev" : "http://127.0.0.1:" + target;
const browser = await chromium.launch({ channel: "chrome", args: ["--mute-audio", "--renderer-process-limit=2",
  "--enable-gpu", "--ignore-gpu-blocklist", ...process.platform === "win32" ? ["--use-angle=d3d11"] : []] });
try {
  const errors = [];
  const page = await browser.newPage({ serviceWorkers: "block", viewport: {width: 1366, height: 820} });
  page.setDefaultTimeout(60000);
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/*", route => {
    const r = route.request(), url = new URL(r.url());
    return ["GET", "HEAD"].includes(r.method()) && (url.origin === base || ["blob:", "data:"].includes(url.protocol)) ?
      route.continue() : route.abort();
  });
  await page.addInitScript(() => {
    localStorage.setItem("sttr-race-settings", JSON.stringify({
      gridSize: 8, laps: 3, chosenSlot: 8, placementMode: "choose", skillMode: "club",
    }));
  });
  await page.goto(base, { waitUntil: "commit" });
  await page.waitForFunction(() => window.__sttr && !document.body.classList.contains("loading"));
  await page.keyboard.press("q");
  await page.evaluate(() => __sttr.startAIRace());
  await page.waitForFunction(() => __sttr.info().started && __sttr.info().ticks > 40 && __sttr.info().countdownMs <= 0);
  let crossedAt;
  if (drive) {
    // Take the start through keyboard -> pedal help -> quantization -> WASM.
    // Only the later lap and service events are scripted.
    await page.keyboard.down("w");
    try {
      await page.waitForFunction(() => __sttr.info().speed >= 100 / 3.6 || __sttr.info().ticks > 4100);
      crossedAt = await page.evaluate(() => __sttr.info().ticks);
      assert.ok(crossedAt < 4100, "A standing start did not reach 100 km/h");
    } finally { await page.keyboard.up("w"); }
  }
  if (process.argv.includes("--lift")) {
    assert.ok(drive, "use --lift with --drive so there is stint history to preserve");
    if (output) await page.screenshot({ path: join(output, "before-lift.png") });
    await page.evaluate(() => {
      const { aiRace: race, sim } = __sttr;
      const step = race.stepPhysics, lift = sim.rejoin;
      const history = () => ({
        lap: race.playerLap, time: race.raceElapsedMs, contacts: race.totalContacts,
        energy: sim.energy(), harvest: sim.harvested(),
        wheels: Array.from({ length: 4 }, (_, i) => [sim.tireWear(i), sim.tireFlat(i), sim.brakeTemp(i), sim.tireTemp(i), sim.tireCore(i)]),
      });
      // Trigger only the fall signal on a single app frame. Use the actual
      // WASM, edge selection, live rivals and marshals for everything else.
      race.stepPhysics = function(dt, playerSim, state, ...rest) {
        const result = step.call(this, dt, playerSim, state, ...rest);
        race.stepPhysics = step;
        state.pos[1] = -1e4;
        window.liftCheck = { tick: state.tick, checkpoints: state.checkpoints, before: history() };
        return result;
      };
      sim.rejoin = function(other) {
        const pose = [...sim.rejoinPose(other)];
        const restored = lift.call(this, other);
        sim.rejoin = lift;
        const view = new DataView(sim.e.memory.buffer, sim.e.sim_state_ptr(), 200);
        Object.assign(window.liftCheck, {
          restored, pose: pose.slice(0, 3), after: history(), afterTick: view.getUint32(0, true),
          afterCp: view.getUint32(192, true), landed: [4, 8, 12].map(i => view.getFloat32(i, true)),
        });
        return restored;
      };
    });
    await page.waitForFunction(() => window.liftCheck?.after || __sttr.info().ticks > 4700);
    const lift = await page.evaluate(() => window.liftCheck);
    assert.ok(lift?.restored, "could not lift the car behind the race field");
    assert.deepEqual(lift.after, lift.before);
    assert.equal(lift.tick, lift.afterTick);
    assert.equal(lift.afterCp, lift.checkpoints);
    assert.deepEqual(lift.landed, lift.pose);
    await page.waitForFunction(tick => __sttr.info().ticks > tick + 240, lift.tick);
    if (output) await page.screenshot({ path: join(output, "after-lift.png") });
    const next = await page.evaluate(() => [__sttr.aiRace.playerLap, __sttr.aiRace.totalContacts, __sttr.info().speed]);
    assert.deepEqual(next.slice(0, 2), [lift.before.lap, lift.before.contacts]);
    assert.ok(next[2] < 2, "car did not settle after the lift");
    console.log("Recovered at tick", lift.tick, "lap", lift.before.lap, "brake temperatures", lift.after.wheels.map(w => w[2]), "contacts", next[1]);
  }
  await page.evaluate(stop => {
    const {aiRace: race, pitMgr: pits} = __sttr;
    if (race.totalLaps !== 3 || race.cars.length !== 7) throw Error("need three laps and seven rivals");
    document.getElementById("name").value = "UNLISTED";
    race.playerBestLapMs = 64500;
    race.raceElapsedMs = 64500;
    race.playerLap = 2;
    race._playerLapsDone = 1;
    race.onLapProgress({ type: "lap_complete", lap: 1, nextLap: 2, lapMs: 64500 });
    for (const [lap, time, code] of [[2,88000,"M"],[3,165000,"H"]]) {
      race.raceElapsedMs = time;
      const snap = { ...pits.snapshot(), nextCompound: code, serviceDuration: 2.6, stoppedSeconds: 2.9 };
      pits.onServiceStart(snap);
      if (stop && lap === 3) {
        if (!race.redFlag({ reason: "crash" })) throw Error("Red flag failed");
        race.raceElapsedMs += 2900;
        pits.onServiceComplete(snap);
        race.endCooldown();
        return;
      }
      race.raceElapsedMs += 2900;
      pits.onServiceComplete(snap);
      if (lap === 2) {
        race.stewards.add(race, { reason: "pit_speed", text: "UNLISTED", seconds: 5 });
        race.raceElapsedMs = 140000;
        race.playerLap = 3;
        race._playerLapsDone = 2;
        race.onLapProgress({ type: "lap_complete", lap: 2, nextLap: 3, lapMs: 75500 });
      }
    }
    race.raceElapsedMs = 211200;
    race._playerLapsDone = 3;
    race._playerFlag(3, 71200);
    race.endCooldown();
  }, stopped);
  const button = page.getByRole("button", { name: "Save race report" });
  await button.waitFor();
  if (drive && !stopped) {
    await page.locator("#result .standingStart summary").click();
    assert.match(await page.locator("#result .standingStart p").innerText(), /wheelspin/);
    if (output) {
      const detail = page.locator("#result .standingStart");
      const center = el => el.scrollIntoView({ block: "center", behavior: "instant" });
      await detail.evaluate(center);
      await page.screenshot({ path: join(output, "standing-start.png") });
      for (const [width, height] of [[390, 844], [320, 680], [600, 844], [844, 390]]) {
        await page.setViewportSize({ width, height });
        await page.evaluate(async () => {
          await document.fonts.ready;
          for (const el of document.querySelectorAll("#menu,#resultMore")) el.scrollTop = 0;
        });
        await page.screenshot({ path: join(output, "classification-" + width + ".png") });
        await detail.evaluate(center);
        assert(await detail.evaluate(el => {
          const box = el.getBoundingClientRect();
          const footer = document.querySelector("#menu .actions").getBoundingClientRect();
          return box.top >= 0 && box.bottom <= Math.min(window.innerHeight, footer.top) + 1;
        }), "Launch details covered at " + width + " px");
        await page.screenshot({ path: join(output, "standing-start-" + width + ".png") });
        const overflow = await page.evaluate(() => Array.from(document.querySelectorAll(
          "#menu,#resultMore,#result,.raceResultsTable,th,td,.podiumCard,.standingStart,.standingStart summary,.standingStart p"
        )).filter(el => el.closest("#menu") && el.scrollWidth > el.clientWidth + 1)
          .map(el => [el.id || el.tagName, el.clientWidth, el.scrollWidth]));
        assert.deepEqual(overflow, [], "Overflow at " + width + "px " + JSON.stringify(overflow));
      }
      await page.setViewportSize({ width: 1366, height: 820 });
    }
  }
  await button.scrollIntoViewIfNeeded();
  if (output) await page.screenshot({ path: join(output, "race-results.png") });
  const [download] = await Promise.all([page.waitForEvent("download"), button.click()]);
  assert.match(download.suggestedFilename(), /^apex-race-[a-f0-9]{8}-dry\.json$/);
  const text = await readFile(await download.path(), "utf8");
  assert.ok(!text.includes("UNLISTED"));
  if (output) await download.saveAs(join(output, "synthetic-race.json"));
  const report = JSON.parse(text);
  assert.equal(report.classification.length, 8);
  const driver = report.classification.find(x => x.driver === "player");
  assert.equal(report.redFlag, stopped);
  if (drive) {
    const { observedMs, greenTo30Ms, greenTo100Ms, poweredSpinMs: spin } = report.start;
    assert.ok(greenTo30Ms > 0 && greenTo30Ms < greenTo100Ms);
    assert.ok(greenTo100Ms <= crossedAt * 2.5);
    assert.equal(observedMs, greenTo100Ms);
    assert.ok(Math.max(spin.RL, spin.RR) <= spin.either && spin.either <= Math.min(observedMs, spin.RL + spin.RR));
    console.log("Start", JSON.stringify(report.start));
    const save = page.getByRole("button", { name: "Save race telemetry as CSV" });
    const [telemetry] = await Promise.all([page.waitForEvent("download"), save.click()]);
    const csv = await readFile(await telemetry.path(), "utf8");
    const [header, ...rows] = csv.trimEnd().split("\n").map(line => line.split(","));
    assert.equal(header.length, 77);
    assert.equal(header[69], "wheel_omega_fl_rad_s");
    assert.equal(header[76], "tire_flat_rr");
    assert.ok(rows.every(row => row.length === header.length));
    assert.ok(Number(rows.at(-1)?.[0]) >= Math.floor(crossedAt / 20) / 20, "Missing race launch");
    assert.ok(rows.some(row => Number(row[69]) > 0 && row[76] !== ""));
    if (output) await telemetry.saveAs(join(output, "race-telemetry.csv"));
    console.log("Race telemetry", rows.length, "samples through", rows.at(-1)[0], "seconds");
  }
  if (stopped) {
    assert.equal(driver.stops, 1);
    assert.equal(report.laps.length, 2);
    assert.equal(report.services.length, 1);
    assert.equal(report.interruptedService.lap, 3);
    assert.equal(report.interruptedService.before.compound, "M");
    assert.deepEqual(report.decisions.map(d => d.reason), ["pit_speed"]);
    assert.equal(await page.locator("#result .podiumCards, #result .raceStory, #result .levelAdvice, #result .standingStart").count(), 0);
    assert.doesNotMatch(await page.locator("#menu").innerText(), /Achievement:|you win|on the podium/i);
    assert.equal(report.stoppedAtMs, 165000);
    assert.ok(report.classification.every(row => row.classifiedTimeMs === null));
    assert.match(await page.locator("#result").innerText(), /2:45\.000/);
  } else {
    const chart = page.locator("#result .raceStory svg");
    assert.equal(await chart.locator("text.who.you").textContent(), "You");
    assert.equal(await chart.locator("path.line.you").count(), 1);
    assert.equal(await chart.locator("text.who").count(), report.classification.filter(c => !c.retired).length);
    assert.equal(driver.stops, 2);
    assert.equal(report.stoppedAtMs, null);
    assert.equal(driver.penaltySec, 5);
    assert.equal(driver.finishTimeMs, 211200);
    assert.equal(driver.classifiedTimeMs, 216200);
    // Order and gaps already include the five-second pit penalty. The
    // downloaded crossing and the lap splits are always on the race clock.
    assert.equal(driver.position, 1);
    assert.equal(await page.locator("#result .podiumCard.p1 .pcGap").innerText(), "3:36.200");
    assert.equal(await page.locator("#result .raceResultsTable tbody tr:first-child td:last-child").innerText(), "3:36.200");
    assert.equal(driver.completedLaps, 3);
    assert.doesNotMatch(await page.locator("#result").innerText(), /with penalties the win goes/);
    assert.ok(report.decisions.some(d => d.driver === "player" && d.seconds === 5));
    assert.deepEqual(report.laps.map(l => l.lapMs), [64500,75500,71200]);
    assert.deepEqual(report.laps.map(l => l.compound), ["S","M","H"]);
    assert.deepEqual(report.services.map(s => [s.lap, s.before.compound, s.after.compound, s.workMs, s.holdMs]),
      [[2, "S", "M", 2600, 300], [3, "M", "H", 2600, 300]]);
    assert.equal(report.interruptedService, null);
  }
  assert.deepEqual(errors, []);
  console.log("Downloaded", report.event, text.length, "characters, eight cars", stopped ? "stopped mid-service" : "three laps, two services, one penalty");
} finally { await browser.close(); }
