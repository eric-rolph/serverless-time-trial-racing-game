#!/usr/bin/env node
// Chrome + real WebGL on loopback. Example: node tools/pit-visual-check.mjs <output folder> [gp club week-902651]
// Stage deterministic practice situations. No server submission, public requests or graphics mocks.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { checkWebGL, freeze } from "./practice-webgl.mjs";

const [out, ...layouts] = process.argv.slice(2);
assert.ok(out, "Pass an output folder");
await mkdir(out, { recursive: true });

async function prepare() {
  const game = window.__sttr;
  await game.startAIRace();
  game.setLighting("midday");
  game.setPostFx(false);
  game.setInputOverride(() => ({ steer: 0, throttle: 0, brake: 1 }));
  game.skipCountdown();
  game.advance(20);
  const { sim, pitMgr: pit, aiRace: race, ambience, scene, postFx } = game;
  const { camera, renderer } = postFx;
  const lane = ambience.userData.pitLane, layout = ambience.userData.layout;
  const { base, th0, fwdOut, playerBox: box, laneZ, boxZ, pitL, waypoints } = lane;
  const side = lane.sideOut, half = pitL / 2;
  const toLocal = p => [
    (p[0] - base[0]) * th0[0] + (p[2] - base[2]) * th0[2],
    (p[0] - base[0]) * fwdOut[0] + (p[2] - base[2]) * fwdOut[2],
  ];
  const point = (along, z, lift = 0) => {
    const x = base[0] + th0[0] * along + fwdOut[0] * z;
    const w = base[2] + th0[2] * along + fwdOut[2] * z;
    return [x, layout.sampleGroundHeight(x, w) + lift, w];
  };
  const post = layout.items.find(it => it.tag === "pit_bollard");
  const mark = ambience.getObjectByName("Pit entry bollard");
  const collider = layout.worldColliders.find(c => c.id === post.colliderId);
  const gl = renderer.getContext(), debug = gl.getExtension("WEBGL_debug_renderer_info");
  const offset = Math.hypot(mark.position.x - collider.pos[0], mark.position.z - collider.pos[2]);
  const at = (x, z) => {
    const p = point(x, z, .90);
    // A grid pose resets the kernel's pit surface bit even between two
    // identical pit poses. Pair it with the same reset as a session start.
    pit.reset();
    sim.setGridPose(...p, lane.yaw);
    sim.setPitSurface(pit.project(p).onPitAsphalt ? 1 : 0);
    for (let k = 0; k < 15; ++k) game.advance(20);
  };
  // Exercise release through the same AI path follower and player service logic as a race.
  function pass() {
    const c = race.cars[0], first = lane.boxes[0], at = box.along - .2;
    const j = lane.entryPts.length - 1;
    const P = race._pitPath, dist = at - lane.mouthInAlong + P.cum[j];
    const n = P.cum.findIndex(d => d > dist) - 1;
    const prog = n + (dist - P.cum[n]) / (P.cum[n + 1] - P.cum[n]);
    Object.assign(c, { pitPhase: "exiting", pitBox: first, pitBoxAlong: first.along,
      pitAt: dist, pitProg: prog, pitSide: 0, pitWait: 0, pitEntryDist: dist, pitPrevAlong: at,
      pitEntryBlendLen: 8, v: lane.speedLimitMps, yaw: lane.yaw });
    const p = point(at, laneZ);
    for (let k = 0; k < 3; k++) c.pos[k] = c.was[k] = p[k];
    return c;
  }
  function overhead(eye, target, fov = 50) {
    game.setCamera("chase");
    game.renderOnce(16);
    const cam = camera.clone();
    cam.position.set(...point(...eye));
    cam.up.set(0, 1, 0);
    cam.lookAt(...point(...target));
    cam.fov = fov;
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    game.lighting.update(20, cam, false, false);
    renderer.setRenderTarget(null);
    renderer.render(scene, cam);
    return renderer.domElement.toDataURL("image/jpeg", .95);
  }
  function cockpit() {
    game.setCamera("cockpit");
    for (let k = 0; k < 4; k++) game.renderOnce(16);
    return renderer.domElement.toDataURL("image/jpeg", .95);
  }
  let traffic, pair, closest = Infinity;
  // Both rivals target one stall. Only the initial conditions are staged.
  // The race controller brakes, waits, chooses when to pull out and rejoins.
  const shared = lane.boxes[1];
  function enter(c) {
    const first = waypoints[0];
    Object.assign(c, { pitPhase: "entering", pitBox: shared, pitBoxAlong: shared.along,
      pitAt: 0, pitProg: 0, pitSide: 0, pitWait: 0, pitEntryDist: 0, pitPrevAlong: toLocal(first)[0],
      pitEntryBlendLen: 8, pitTimer: 0, pitComing: "", pitCrossedSF: false, v: 30, yaw: lane.yaw,
      s: race._pitPath.sIn, launchElapsed: 5, pitStops: 0, drs: false, wingOpen: 0 });
    for (let k = 0; k < 3; ++k) c.pitEntryStartPos[k] = c.pos[k] = c.was[k] = first[k];
  }
  const stackStep = () => {
    game.advance(20);
    const [a, b] = pair;
    if (a.pitPhase !== "track" && b.pitPhase !== "track") closest = Math.min(closest, a.pitAt - b.pitAt);
  };
  const stackView = () => overhead([shared.along + 6, -17, 12], [shared.along - 2, -4, .4], 52);
  window.auditPit = function(view) {
    let data;
    switch (view) {
      case "entry":
      case "exit": {
        const sign = view === "entry" ? -1 : 1, span = lane[view].span;
        const mid = sign * (half + 4.2 + span * .5);
        data = overhead([mid - sign * 3, -31, span * .54], [mid, -10], 65);
        break;
      }
      case "row": data = overhead([half * .85, -33, 26], [0, -5], 61); break;
      case "nose": data = overhead([-half - 12, -11, 5], [-half, laneZ - 1, .7], 47); break;
      case "entry-cockpit": {
        const [a, z] = toLocal(lane.entryPts[Math.round(lane.entryPts.length * .60)]);
        at(a, z);
        data = cockpit();
        break;
      }
      case "row-cockpit": at(-half + 3, laneZ); data = cockpit(); break;
      case "exit-cockpit": at(half - 9, laneZ); data = cockpit(); break;
      case "service": {
        at(box.along, boxZ);
        for (let k = 0; k < 18; k++) game.advance(30);
        data = overhead([box.along + 8, -12, 7], [box.along, boxZ, .3], 39);
        break;
      }
      case "hold": {
        for (let k = 0; k < 160 && pit.serviceRemaining > .35; k++) game.advance(20);
        traffic = pass();
        game.advance(60);
        data = overhead([box.along - 3, -14, 13], [box.along, -4, .4], 48);
        break;
      }
      case "hold-cockpit": data = cockpit(); break;
      case "release": {
        for (let k = 0; k < 45 && pit.state === "servicing"; k++) game.advance(30);
        data = overhead([box.along - 3, -14, 13], [box.along, -4, .4], 48);
        break;
      }
      case "release-cockpit": data = cockpit(); break;
      case "stack": {
        pair = race.cars.slice(1, 3);
        const [a, b] = pair;
        enter(a);
        for (let i = 0; i < 36; ++i) game.advance(20);
        enter(b);
        for (let i = 0; i < 600; ++i) {
          stackStep();
          if (a.pitPhase === "pitting" && b.v < .8) break;
        }
        data = stackView();
        break;
      }
      case "peel": {
        for (let i = 0; i < 300 && pair[0].pitPrevAlong < shared.along + 2.8; ++i) stackStep();
        data = stackView();
        break;
      }
      case "second": {
        for (let i = 0; i < 300 && pair[1].pitPhase === "entering"; ++i) stackStep();
        data = stackView();
        break;
      }
      case "clear": {
        for (let i = 0; i < 850 && pair.some(c => c.pitPhase !== "track"); ++i) stackStep();
        data = stackView();
        break;
      }
    }
    const s = pit.snapshot();
    return { data, state: s.state, held: !!s.unsafeReleaseHold, remaining: s.serviceRemaining, visits: s.pitVisits,
      pos: toLocal(game.info().pos), v: game.info().speed, tick: sim.state().tick,
      warnings: race.stewards.player.times, limits: sim.limits({}).count,
      pair: pair?.map(c => ({ pos: toLocal(c.pos), v: c.v, phase: c.pitPhase, stops: c.pitStops })), closest,
      rival: traffic && { pos: toLocal(traffic.pos), kmh: traffic.v * 3.6, phase: traffic.pitPhase },
      message: document.getElementById("pitHud")?.innerText, fault: !!game.fault };
  };
  return { gpu: debug && gl.getParameter(debug.UNMASKED_RENDERER_WEBGL), offset,
    post: toLocal(mark.position.toArray()), movable: ambience.userData.movables.has(post.colliderId), laneZ, boxZ,
    entryType: lane.entry.name, exitType: lane.exit.name,
    entry: toLocal(waypoints[0]), exit: toLocal(waypoints.at(-1)), half, side, wallShift: lane.wallShift,
    box: box.along, race: race.phase, active: race.active, cars: race.cars.length, player: game.info().started };
}

await checkWebGL(layouts.length ? layouts : ["gp", "club", "week-902651"], async (page, name, errors) => {
  const info = await page.evaluate(prepare);
  console.log(name, info);
  await freeze(page);
  await page.keyboard.press("p");
  const plan = await page.evaluate(() => {
    __sttr.renderOnce(20);
    const { hidden, innerText } = document.getElementById("pitMfd");
    return { hidden, innerText, forecast: document.getElementById("pmWindow").textContent };
  });
  console.log(name, plan);
  assert.ok(!plan.hidden && plan.forecast && plan.innerText.includes("Rejoin P"));
  await page.screenshot({ path: join(out, name + "-strategy.jpg"), quality: 94 });
  await page.keyboard.press("p");
  const rows = {};
  for (const view of ["entry", "row", "exit", "nose", "entry-cockpit", "row-cockpit", "exit-cockpit",
    "service", "hold", "hold-cockpit", "release", "release-cockpit", "stack", "peel", "second", "clear"]) {
    const { data, ...row } = await page.evaluate(v => window.auditPit(v), view);
    rows[view] = row;
    console.log(name, view, JSON.stringify(row));
    await writeFile(join(out, name + "-" + view + ".jpg"), Buffer.from(data.split(",")[1], "base64"));
    if (view.endsWith("-cockpit")) await page.screenshot({ path: join(out, name + "-" + view + "-hud.jpg"), quality: 94 });
  }
  await writeFile(join(out, name + ".json"), JSON.stringify({ info, plan, rows, errors }, null, 2));
  assert.ok(info.offset < 1e-4 && info.movable && info.active && info.cars === 7);
  assert.ok(rows.hold.held && rows["hold-cockpit"].held && rows.hold.visits === 0);
  assert.ok(Math.abs(rows.hold.remaining - .30) < 1e-6);
  for (const s of [rows.service, rows.hold, rows.release]) {
    assert.ok(!s.fault && s.v < .15 && Math.hypot(s.pos[0] - info.box, s.pos[1] - info.boxZ) < .15);
  }
  assert.equal(rows.release.state, "released");
  assert.equal(rows.release.visits, 1);
  assert.ok(Object.values(rows).every(r => !r.fault && r.warnings === 0 && r.limits === 0));
  assert.ok(rows.hold.rival.kmh > 77 && rows.hold.rival.kmh <= 80);
  assert.ok(rows.stack.pair[0].phase === "pitting" && rows.stack.pair[1].v < 1);
  assert.equal(rows.peel.pair[0].phase, "exiting");
  assert.equal(rows.second.pair[1].phase, "pitting");
  assert.ok(rows.clear.closest > 6 && rows.clear.closest < 9);
  assert.ok(rows.clear.pair.every(c => c.stops === 1 && c.phase === "track"));
}, page => page.addInitScript(() => {
  localStorage.setItem("sttr-race-settings", JSON.stringify({ sessionMode: "ai_race", gridSize: 8, laps: 10 }));
}));
