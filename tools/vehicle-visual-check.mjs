#!/usr/bin/env node
// Repeatable local livery views in the actual lighting rig, then an instrumented launch and brake.
// --all every team, --stills the pictures alone, --clay every team in one plain grey with the height of its outline.
// --teams=a,b and --views=side,far take a part of the set, painted or with --clay, for quick looks while shaping.
// --light=midday|overcast|night|wet takes the pictures in that light; midday without it.
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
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
  // Close views of the parts that carry the detail: wing, halo, wheel, floor edge and diffuser.
  fwing: [[1.30, .22, 3.62], [.22, -.03, 2.22], 24],
  fwingtop: [[-.95, 1.25, 3.25], [-.30, -.02, 2.18], 26],
  endplate: [[2.30, .16, 2.75], [.62, -.02, 2.14], 18],
  halo: [[1.45, 1.12, 1.95], [0, .56, .16], 26],
  haloside: [[2.7, .72, .25], [0, .56, .14], 20],
  wheel: [[2.5, .18, 2.35], [.84, .0, 1.30], 20],
  floor: [[2.5, .22, 1.05], [.60, -.04, .30], 28],
  diffuser: [[.75, .20, -3.95], [.05, .0, -1.75], 22],
  // From low beside the track, as a camera there sees the car, and the engine cover from behind the rear wheel.
  trackside: [[-6, .6, 2.5], [0, .2, .2], 22],
  cover: [[3.4, 1.0, -2.2], [0, .40, -.85], 22],
  // The painted car from where the driver behind sits and through the long lens from 60 m, as in the grey set.
  chase: [[0, 1.25, -7.2], [0, .35, 0], 30],
  far: [[-5.5, 1.8, 60], [0, .2, .1], 4.6],
};
// The shapes alone, for telling the teams apart without paint: the views a critic pairs, close and through a long lens from 60 m,
// and from where the driver behind sits. --clay takes these of every team, all in one grey, and measures the outline.
const clayAngles = {
  side: [[6, .55, .1], [0, .22, .1], 30],
  front: [[0, .62, 9.5], [0, .22, 0], 17],
  back: [[0, .62, -9.5], [0, .22, 0], 17],
  three: [[4.4, 1.5, 6.2], [0, .12, .35], 25],
  rearthree: [[4.2, 1.5, -6.4], [0, .16, -.35], 25],
  top: [[.01, 6, .1], [0, 0, .1], 27, true],
  chase: [[0, 1.25, -7.2], [0, .35, 0], 30],
  // The pit wall stands 7 m to the side, so the long lens looks along the track, as most trackside cameras do.
  far: [[-5.5, 1.8, 60], [0, .2, .1], 4.6],
  farrear: [[-5.5, 1.8, -60], [0, .2, -.1], 4.6],
};
// Every mesh of the car in the same matte grey, glass and marks hidden, until the returned function is called. Then the
// height of the outline every 10 cm along the car, above the road it stands on.
async function clay() {
  const T = await import("/vendor/three.module.js");
  const { ROAD_Y } = await import("/js/car-size.js");
  const { car } = window.__sttr, grey = new T.MeshStandardMaterial({ color: 0x8b8e92, roughness: .62, metalness: 0 });
  const rubber = new T.MeshStandardMaterial({ color: 0x3a3c40, roughness: .85, metalness: 0 });
  const kept = [], rows = new Map(), p = new T.Vector3();
  car.updateWorldMatrix(true, true);
  const inverse = car.matrixWorld.clone().invert();
  car.traverse(mesh => {
    if (!mesh.isMesh || !mesh.visible) return;
    const m = [mesh.material].flat()[0], see = !m.transparent && m.opacity === 1 && !mesh.isSprite;
    kept.push([mesh, mesh.material, mesh.visible]);
    if (!see) { mesh.visible = false; return; }
    mesh.material = /tyre|tire/i.test(mesh.name + " " + m.name) ? rubber : grey;
    const at = mesh.geometry.attributes.position;
    if (mesh.isInstancedMesh || mesh.isSkinnedMesh || !at) return;
    for (let i = 0; i < at.count; i++) {
      p.fromBufferAttribute(at, i).applyMatrix4(mesh.matrixWorld).applyMatrix4(inverse);
      const k = Math.round(p.z * 10), r = rows.get(k) ?? rows.set(k, { z: k / 10, low: 9, high: -9, half: 0, lowMid: 9 }).get(k);
      const y = p.y - ROAD_Y;
      r.low = Math.min(r.low, y); r.high = Math.max(r.high, y); r.half = Math.max(r.half, Math.abs(p.x));
      if (Math.abs(p.x) < .25) r.lowMid = Math.min(r.lowMid, y);
    }
  });
  // The wheels are no part of the car's group, and the ring on their rims has the colour of the team.
  window.__sttr.scene.traverse(mesh => {
    if (mesh.name !== "AR-01 / rim accent") return;
    kept.push([mesh, mesh.material, mesh.visible]);
    mesh.visible = false;
  });
  window.unclay = () => { for (const [mesh, material, visible] of kept) { mesh.material = material; mesh.visible = visible; } };
  const round = v => Math.round(v * 1000) / 1000;
  return [...rows.values()].sort((a, b) => b.z - a.z).map(r => ({ z: r.z, low: round(r.low), lowMid: round(r.lowMid), high: round(r.high), half: round(r.half) }));
}

// Hold the camera relative to the hinge so the same 1 mm rows are sampled
// throughout articulation. Swap only the title field, keeping the real mesh,
// paint shader and finish. Isolate the moving pair from the fixed mainplane.
async function bannerCheck() {
  const T = await import("/vendor/three.module.js");
  const { LIVERY_ZONES } = await import("/js/liveries.js");
  const { car, postFx: { renderer } } = window.__sttr;
  const flap = car.userData.drsFlap, source = flap.getObjectByName("AR-01 / DRS scarlet");
  const paint = source.material.userData.liveryUniforms.uLiveryTop, original = paint.value;
  const scene = new T.Scene(), mesh = new T.Mesh(source.geometry, source.material);
  scene.add(mesh, new T.AmbientLight(0xffffff, 2));
  const target = new T.WebGLRenderTarget(640, 192), previous = renderer.getRenderTarget();
  const camera = new T.OrthographicCamera(-.32, .32, .096, -.096, .1, 2);
  const canvas = document.createElement("canvas");
  canvas.width = original.image.width;
  canvas.height = original.image.height;
  const ctx = canvas.getContext("2d"), probe = new T.CanvasTexture(canvas);
  probe.colorSpace = original.colorSpace;
  probe.anisotropy = original.anisotropy;
  const { z, cap } = LIVERY_ZONES.top.rearWing;
  const pixels = color => {
    ctx.fillStyle = color;
    ctx.fillRect(0, (2.45 - z - cap / 2) / 4.70 * canvas.height, canvas.width, cap / 4.70 * canvas.height);
    probe.needsUpdate = true;
    renderer.render(scene, camera);
    const data = new Uint8Array(target.width * target.height * 4);
    renderer.readRenderTargetPixels(target, 0, 0, target.width, target.height, data);
    return data;
  };
  const rows = [];
  try {
    paint.value = probe;
    renderer.setRenderTarget(target);
    for (const stroke of [0, .5, 1]) {
      car.userData.updateTelemetry({ wingPosition: stroke, timeSec: 1.1 });
      if (Math.abs(flap.rotation.x + stroke * .58) > 1e-5) throw Error("Stuck rear actuator");
      source.updateWorldMatrix(true, false);
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(source.matrixWorld);
      mesh.matrixWorldNeedsUpdate = true;
      for (const face of [-1, 1]) {
        const y = .646 - flap.position.y;
        camera.position.copy(source.localToWorld(new T.Vector3(0, y, face)));
        camera.up.set(0, 1, 0).transformDirection(source.matrixWorld);
        camera.lookAt(source.localToWorld(new T.Vector3(0, y, 0)));
        const a = pixels("#000"), b = pixels("#fff");
        let upper = 0, lower = 0;
        for (let i = 0; i < a.length; i += 4) {
          if (Math.abs(a[i] - b[i]) < 32) continue;
          const mm = 550 + Math.floor(i / 4 / target.width);
          if (mm >= 631 && mm < 689) upper++;
          if (mm >= 585 && mm < 617) lower++;
        }
        rows.push({ stroke, face, upper, lower });
      }
    }
  } finally {
    paint.value = original;
    renderer.setRenderTarget(previous);
    target.dispose();
    probe.dispose();
    car.userData.updateTelemetry({ wingPosition: 0, timeSec: 1.1 });
  }
  return rows;
}

// Check the finished side atlas. A few colour samples along the baseline
// can miss a dot or stripe that crosses the lettering in between.
async function finCheck() {
  const { getTeamLiveryTextures, LIVERY_ZONES, TEAM_LIVERIES } = await import("/js/liveries.js");
  const { teamZones } = await import("/js/car-shape.js");
  const { paintTeam } = await import("/js/paint-designs.js");
  const rows = [];
  for (const team of TEAM_LIVERIES) {
    const hasPartner = team.id !== "solara" && team.id !== "hyperion";
    const zones = teamZones(team.id, LIVERY_ZONES).side;
    for (const design of ["team", "kurokawa", "camouflage", "honeycomb"]) {
      const marks = hasPartner ? ["fin"] : [];
      if (design !== "team") marks.push("number");
      if (!marks.length) continue;
      const paint = design === "team" ? team : paintTeam(team, { design, colours: "polar" });
      const image = getTeamLiveryTextures(paint).sideMap.image;
      const kx = image.width / 4.70, ky = image.height / 2 / 1.14;
      for (const mark of marks) for (const face of [-1, 1]) {
        const f = zones[mark], partner = mark === "fin";
        const w = (partner ? .55 : .54) * f.len, h = (partner ? .86 : .85) * f.cap;
        const x = (face > 0 ? 2.45 - f.z : f.z + 2.25) * kx;
        const y = (.96 - f.y) * ky + (face > 0 ? 0 : image.height / 2);
        const angle = face * Math.atan(f.tilt * ky / kx), c = Math.cos(angle), s = Math.sin(angle);
        const left = Math.floor(x) - 100, top = Math.floor(y) - 64;
        const pixels = image.getContext("2d").getImageData(left, top, 200, 128).data;
        const rim = [], field = [];
        for (let j = 0; j < 128; j++) for (let i = 0; i < 200; i++) {
          const u = (left + i + .5 - x) / kx, v = (top + j + .5 - y) / ky;
          const margin = Math.min(w - Math.abs(u * c + v * s), h - Math.abs(v * c - u * s));
          if (margin < .004) continue; // Allow for antialiasing at the outside edge.
          const p = (j * 200 + i) * 4;
          const luma = pixels[p] * .299 + pixels[p + 1] * .587 + pixels[p + 2] * .114;
          field.push(luma);
          if (margin < .006) rim.push(luma);
        }
        const strokes = field.filter(value => Math.abs(value - rim[0]) > 52).length;
        rows.push({ id: team.id, design, mark, face, rim: Math.max(...rim) - Math.min(...rim), strokes, area: field.length });
      }
    }
  }
  return rows;
}

async function setup(light) {
  const game = window.__sttr;
  await game.reset({ countdownMs: 500 });
  game.setLighting(light);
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
  const info = await page.evaluate(setup, args.find(a => a.startsWith("--light="))?.slice(8) ?? "midday");
  assert.ok(!info.ranked && !info.fault);
  await freeze(page);
  console.log(info);
  // The player's own car gets its finer side picture 2.5 s after it is first seen (car.js, fineSide), and the clock stands still
  // here. Let it run for that car alone until the picture is on the card, then set it back, so that every light and cloud stays.
  const fine = () => page.evaluate(async () => {
    const game = window.__sttr, still = performance.now;
    let side = null, late = 0;
    game.car.traverse(o => { side ??= [o.material].flat().find(m => m?.userData?.liveryUniforms)?.userData.liveryUniforms.uLiverySide; });
    const first = side?.value;
    performance.now = () => still() + late;
    for (let k = 0; side && side.value === first && k < 600; k++) {
      late += k ? 30 : 2600;
      game.renderOnce(0);
      await new Promise(done => setTimeout(done, 2));
    }
    performance.now = still;
    return !!side && side.value !== first;
  });
  // The car mirrors its surroundings from the second frame on: the first picture would be darker than all the others.
  for (let k = 0; k < 3; k++) await page.evaluate(v => { window.portrait(v); }, angles.left);
  const pick = key => args.find(a => a.startsWith(key))?.slice(key.length).split(",");
  const teams = pick("--teams="), views = pick("--views=");
  if (args.includes("--clay")) {
    const outline = {};
    for (const team of info.teams) {
      if (teams && !teams.includes(team)) continue;
      const shape = await page.evaluate(id => {
        const game = window.__sttr;
        game.setLivery(id);
        game.renderOnce(20);
        return game.car.userData.shape;
      }, team);
      assert.equal(shape, team);
      outline[team] = await page.evaluate(clay);
      for (const [id, view] of Object.entries(clayAngles)) if (!views || views.includes(id)) await save(team + "-clay-" + id, await page.evaluate(v => window.portrait(v), view));
      await page.evaluate(() => window.unclay());
      console.log(team, "clay");
    }
    // A set taken in parts keeps the teams of the parts before this one.
    const before = JSON.parse(await readFile(join(out, "outline.json"), "utf8").catch(() => "{}"));
    await writeFile(join(out, "outline.json"), JSON.stringify({ ...before, ...outline }));
    return;
  }
  const banner = await page.evaluate(bannerCheck);
  await writeFile(join(out, "banner.json"), JSON.stringify(banner, null, 2));
  console.log(banner);
  for (const row of banner) {
    assert.ok(row.upper > 30_000, "Lost title on the upper flap " + JSON.stringify(row));
    assert.equal(row.lower, 0, "Title repeated on the lower flap " + JSON.stringify(row));
  }
  if (args.includes("--banner-only")) return;
  if (args.includes("--all") || args.includes("--fin-only")) {
    const fins = await page.evaluate(finCheck);
    await writeFile(join(out, "fins.json"), JSON.stringify(fins, null, 2));
    assert.equal(fins.length, 96);
    for (const row of fins) {
      assert.ok(row.rim <= 8, "Pattern crossing the fin mark " + JSON.stringify(row));
      assert.ok(row.strokes > .06 * row.area, "Missing fin mark " + JSON.stringify(row));
    }
    if (args.includes("--fin-only")) return;
  }
  for (const team of teams ?? (args.includes("--all") ? info.teams : info.teams.slice(0, 1))) {
    const shape = await page.evaluate(id => {
      const game = window.__sttr;
      game.setLivery(id);
      game.renderOnce(20);
      return game.car.userData.shape;
    }, team);
    console.log(team, shape, await fine() ? "fine side picture" : "normal side picture");
    assert.equal(shape, team);
    for (const [id, view] of Object.entries(angles)) {
      if (views && !views.includes(id)) continue;
      const data = await page.evaluate(v => window.portrait(v), view);
      await save(team + "-" + id, data);
    }
  }
  await page.evaluate(() => { __sttr.setLivery(__sttr.teamLiveries[0].id); });
  await fine();
  for (const [id, view] of Object.entries({
    flap: [[-1.46, .27, 2.56], [-.40, .01, 2.06], 18],
    actuator: [[.95, .98, -3.12], [0, .51, -1.83], 24],
    pipe: [[-.40, .47, -2.73], [0, .24, -1.78], 24],
  })) {
    for (const stroke of [0, 1]) {
      await save(id + stroke, await page.evaluate(([v, s]) => window.portrait(v, s), [view, stroke]));
    }
  }
  if (args.includes("--stills")) return; // the pictures alone, for work on the shapes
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
