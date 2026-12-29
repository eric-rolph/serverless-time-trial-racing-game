// Long local Club check for tools/finish-display-check.mjs. Only input controls
// are scripted. Standings, physics, clocks, tyre history and flag are live.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { CAR, brakePedalAt } from "../worker/public/js/car-data.js";
import { speedPlan } from "../worker/public/js/guide-lap.js";
import { parseTrack, circuitGuide } from "../worker/public/js/track.js";

function drive({ line, first, up, down, gears, pedals }) {
  const game = window.__sttr, race = game.aiRace, sim = game.sim;
  if (location.hostname !== "127.0.0.1" || game.info().ranked || game.info().wet ||
      game.track.center.length !== line.length || Math.abs(game.track.center[0][0] - first) > .1)
    throw Error("Use unranked dry practice with the matching track");

  const clamp = (v, max) => Math.max(0, Math.min(max, v));
  let steer = 0, brake = 0, throttle = 0, wait = 0;
  game.setInputOverride(state => {
    if (race.phase === "grid_lights")
      return { steer: 0, brake: 0, throttle: 0, handbrake: true, source: "keyboard" };
    // Look about half a second ahead on the track's 2.5 m stations.
    const v = state.speed, n = line.length, i = Math.round(state.lapProgress * n);
    const target = line[(i + Math.max(4, Math.round((5 + .45 * v) / 2.5))) % n];
    const dx = target[0] - state.pos[0], dz = target[1] - state.pos[2], [x, y, z, w] = state.quat;
    const side = dx * (1 - 2 * (y*y + z*z)) + dz * 2 * (x*z - y*w);
    const forward = dx * 2 * (x*z + y*w) + dz * (1 - 2 * (x*x + y*y));
    const aim = Math.atan2(side, Math.max(1, forward)) / (Math.PI / 6);
    steer += Math.max(-.007, Math.min(.007, aim - steer));

    // Ease the pedals if a driven wheel spins or a front starts to lock.
    const delta = Math.min(race.victoryLap ? 31 : 100, line[(i + 2 + Math.round(.02 * v)) % n][2]) - v;
    const wheels = state.wheels;
    const low = Math.min(wheels[0].slipRatio, wheels[1].slipRatio);
    const high = Math.max(wheels[2].slipRatio, wheels[3].slipRatio);
    throttle += (clamp(.13 + .28 * delta, high > .11 ? .38 : 1) - throttle) * .04;
    brake += (clamp(-.24 * delta, (low < -.13 ? .4 : .92) * pedals[Math.round(v)]) - brake) * .055;
    const shiftUp = --wait <= 0 && sim.rpm() > up && sim.gear() < gears;
    const shiftDown = wait <= 0 && sim.rpm() < down && sim.gear() > 1;
    if (shiftUp || shiftDown) wait = 150;
    const fast = brake < .02 && throttle > .8 && v >= 14 && !race.victoryLap;
    const bend = Math.abs(steer) * v;
    return { steer, brake, throttle, shiftUp, shiftDown, source: "keyboard", drs: fast && bend < 4,
      boost: fast && bend < 6 && high < .1 && sim.energy?.() > .02 };
  });
}

export async function drivePractice(page, layout) {
  assert.match(layout, /^(club|rot-91693[78])$/);
  const data = await readFile(new URL(`../assets/tracks/${layout}/track.bin`, import.meta.url));
  const track = parseTrack(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
  const plan = speedPlan(track, 8.2, 8.6, false), { lineOff } = circuitGuide(track);
  const line = track.center.map(([x, , z], i) => {
    const [dx, , dz] = track.tangent[i], offset = .55 * lineOff[i];
    return [x + dz * offset, z - dx * offset, plan[i]];
  });
  await page.evaluate(drive, { line, first: track.center[0][0], up: CAR.shiftUpRpm, down: CAR.shiftDownRpm,
    gears: CAR.gears.length, pedals: Array.from({ length: 101 }, (_, i) => brakePedalAt(i, false)) });
}

export async function checkClubFinish(page, output) {
  await drivePractice(page, "club");
  await page.waitForFunction(() => __sttr.aiRace.victoryLap || __sttr.info().frozen ||
    __sttr.aiRace.phase === "finished" || __sttr.info().ticks > 92000, null, { timeout: 420000 });
  assert.ok(await page.evaluate(() => __sttr.aiRace.victoryLap), "Expected an outright win");
  await page.screenshot({ path: join(output, "club-flag.png") });
  const flag = await page.locator("#lapTime").innerText();
  assert.equal(await page.locator("#sectorId").innerText(), "FLAG");
  await page.getByRole("button", { name: "Save race report" }).waitFor({ timeout: 165000 });
  await page.evaluate(() => __sttr.setInputOverride(null));
  const download = async (name, file) => {
    const [saved] = await Promise.all([page.waitForEvent("download"),
      page.getByRole("button", { name, exact: true }).click()]);
    await saved.saveAs(join(output, file));
    return readFile(await saved.path(), "utf8");
  };
  const result = JSON.parse(await download("Save race report", "club.json"));
  const csv = await download("Save race telemetry as CSV", "club.csv");
  const [header, ...samples] = csv.trimEnd().split(/\r?\n/).map(line => line.split(","));
  assert.deepEqual(header.slice(0, 2), ["time_s", "lap_progress"]);
  assert.equal(result.classification.length, 8);
  assert.equal(result.laps.length, 3);
  const winner = result.classification[0];
  assert.equal(winner.driver, "player");
  const [minutes, seconds] = flag.split(":").map(Number);
  assert.equal(Math.round((minutes * 60 + seconds) * 1000), winner.finishTimeMs);
  assert.equal(winner.classifiedTimeMs, winner.finishTimeMs);
  const markers = samples.filter(row => row[1] === "1.00000").map(row => Math.round(Number(row[0]) * 1000));
  assert.deepEqual(markers, result.laps.map(lap => lap.atMs));
  assert.equal(markers.at(-1), winner.finishTimeMs);
  assert.ok(Number(samples.at(-1)[0]) * 1000 > winner.finishTimeMs + 45000, "Missing cooldown");
  console.log("Club winner", flag, "lap crossings (ms)", markers, "rows", samples.length);
}
