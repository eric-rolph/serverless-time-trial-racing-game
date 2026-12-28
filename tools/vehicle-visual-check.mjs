#!/usr/bin/env node
// Repeatable local livery views in the actual lighting rig, then an instrumented launch and brake.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { checkWebGL, freeze } from "./practice-webgl.mjs";

const [out, ...args] = process.argv.slice(2);
assert.ok(out, "Pass an output folder");
await mkdir(out, { recursive: true });
const save = async (name, data) => writeFile(join(out, name + ".jpg"), Buffer.from(data.split(",")[1], "base64"));

const angles = {
  left: [[6, 1, 0], [0, .14, .1], 27],
  right: [[-6, 1, 0], [0, .14, .1], 27],
  three: [[3.6, 1.8, 5], [0, .085, .52], 29],
  rear: [[-3.5, 1.8, -4.7], [0, .125, -.4], 30],
  rearwing: [[.82, .92, -4.5], [0, .34, -1.88], 28],
  nose: [[-.85, 1.26, 3.86], [0, .05, 1.68], 32],
  deck: [[2.6, 1.3, -.55], [0, .26, -.23], 36],
  plan: [[.01, 6, .1], [0, 0, .1], 27, true],
};
async function setup() {
  const game = window.__sttr;
  await game.reset({ countdownMs: 500 });
  game.setLighting("midday");
  game.setCamera("chase");
  game.setPostFx(false);
  game.setInputOverride(() => ({ steer: 0, throttle: 0, brake: 1, source: "keyboard" }));
  game.skipCountdown();
  game.advance(20);
  const { car, scene, lighting, postFx } = game;
  const { camera, renderer } = postFx;
  const gl = renderer.getContext(), debug = gl.getExtension("WEBGL_debug_renderer_info");
  window.portrait = function([eye, at, fov, top], stroke) {
    game.renderOnce(20);
    if (stroke != null) {
      car.userData.updateTelemetry({ wingPosition: stroke, timeSec: 1.1 });
      const flaps = ["L", "R"].map(s => car.userData.detachableParts["front_wing_" + s].userData.bodyMeshes[0]);
      if (flaps.some(m => m.morphTargetInfluences?.[0] !== stroke)) throw Error("Stuck front actuator");
      if (Math.abs(car.userData.drsFlap.rotation.x + stroke * .58) > 1e-5) throw Error("Stuck rear actuator");
    }
    const cam = camera.clone();
    const pt = v => car.localToWorld(car.position.clone().set(...v));
    cam.position.copy(pt(eye));
    cam.up.set(...(top ? [1, 0, 0] : [0, 1, 0])).applyQuaternion(car.quaternion);
    cam.lookAt(pt(at));
    cam.fov = fov;
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    lighting.update(20, cam, false, false);
    renderer.setRenderTarget(null);
    renderer.render(scene, cam);
    return renderer.domElement.toDataURL("image/jpeg", .97);
  };
  return { gpu: debug && gl.getParameter(debug.UNMASKED_RENDERER_WEBGL),
    teams: game.teamLiveries.map(t => t.id), ranked: game.info().ranked, fault: !!game.fault };
}
await checkWebGL(["gp"], async page => {
  const info = await page.evaluate(setup);
  assert.ok(!info.ranked && !info.fault);
  await freeze(page);
  console.log(info);
  for (const team of args.includes("--all") ? info.teams : info.teams.slice(0, 1)) {
    const shape = await page.evaluate(id => {
      const game = window.__sttr;
      game.setLivery(id);
      game.renderOnce(20);
      return game.car.userData.shape;
    }, team);
    console.log(team, shape);
    assert.equal(shape, team);
    for (const [id, view] of Object.entries(angles)) {
      const data = await page.evaluate(v => window.portrait(v), view);
      await save(team + "-" + id, data);
    }
  }
  await page.evaluate(() => { __sttr.setLivery(__sttr.teamLiveries[0].id); });
  for (const [id, view] of Object.entries({
    flap: [[-1.46, .27, 2.56], [-.40, .01, 2.06], 18],
    actuator: [[.95, .98, -3.12], [0, .51, -1.83], 24],
    pipe: [[-.40, .47, -2.73], [0, .24, -1.78], 24],
  })) {
    for (const stroke of [0, 1]) {
      await save(id + stroke, await page.evaluate(([v, s]) => window.portrait(v, s), [view, stroke]));
    }
  }
  await page.evaluate(() => {
    const game = window.__sttr;
    game.setPostFx(true);
    game.setCamera("chase");
    game.setInputOverride(() => ({ steer: 0, throttle: window.stopTest ? 0 : 1, brake: window.stopTest ? .9 : 0, source: "keyboard" }));
  });
  const trace = [];
  for (const phase of ["launch", "accelerate", "lift", "brake", "recover"]) {
    const step = await page.evaluate(phase => {
      const game = window.__sttr, { camera, renderer } = game.postFx;
      const rows = [];
      window.stopTest = ["lift", "brake", "recover"].includes(phase);
      const n = { launch: 10, accelerate: 80, lift: 6, brake: 15, recover: 30 }[phase];
      for (let k = 0; k < n; k++) {
        game.renderOnce(40);
        const { speed, gear, ranked } = game.info();
        const p = game.car.worldToLocal(camera.position.clone());
        const pt = (x, y, z) => game.car.localToWorld(p.clone().set(x, y, z)).project(camera);
        const width = pt(.569, .695, -2.035).distanceTo(pt(-.569, .695, -2.035)) * .5;
        rows.push({ phase, speed, gear, ranked, tick: game.sim.state().tick, fov: camera.fov, back: -p.z, height: p.y, width });
      }
      return { rows, data: renderer.domElement.toDataURL("image/jpeg", .96) };
    }, phase);
    await save(phase, step.data);
    await page.screenshot({ path: join(out, phase + "-hud.jpg"), quality: 94 });
    trace.push(...step.rows);
    console.log(phase, step.rows.at(-1));
  }
  const range = key => [Math.min(...trace.map(r => r[key])), Math.max(...trace.map(r => r[key]))];
  const results = { info, fov: range("fov"), back: range("back"), speed: range("speed"), wingWidth: range("width") };
  await writeFile(join(out, "trace.json"), JSON.stringify({ ...results, trace }, null, 2));
  console.log(results);
  assert.ok(trace.every(r => !r.ranked && r.width > 0 && Number.isFinite(r.fov)));
  assert.ok(results.speed[1] > 20 && trace.at(-1).speed < results.speed[1] - 10);
  assert.ok(results.fov[1] - results.fov[0] < 1);
  assert.ok(results.wingWidth[1] / results.wingWidth[0] < 1.04);
  const still = await page.evaluate(() => {
    const knob = document.getElementById("chaseMotion"), calm = document.getElementById("cameraLock");
    const game = window.__sttr, samples = [];
    for (const [on, amount] of [[false, 0], [true, 100]]) {
      knob.value = amount;
      calm.checked = on;
      calm.dispatchEvent(new Event("input"));
      if (knob.disabled !== on) throw Error("Calm preference did not apply");
      window.stopTest = false;
      for (let k = 0; k < 12; ++k) {
        game.renderOnce(40);
        samples.push(game.postFx.camera.fov);
      }
    }
    return samples;
  });
  assert.ok(still.every(f => Math.abs(f - 56) < .005));
});
