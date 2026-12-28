import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { beforeAll, expect, it } from "vitest";
import { crash, crashKind, loadModules, makeRig } from "../../tools/crew_clip.mjs";
import { HURT } from "../../tools/medic_clip.mjs";
import { bones, unfold } from "../public/js/crew-figures.js";
import { AT, BONES, _test, kit, readFigure } from "../public/js/driver-figure.js";

// Check the actual drawn surfaces. A rig can report a perfect reach while
// the wrist is rolled away or the planted foot has shifted the whole torso.
const root = fileURLToPath(new URL("../../", import.meta.url));
const bytes = gunzipSync(readFileSync(new URL("../public/models/crew.bin", import.meta.url)));
const crew = unfold(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
const driver = readFigure(), { REST } = _test;
const distance = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
const rest = v => [0, 1, 2].map(k => crew.position[v * 4 + k] / 4096);

// CPU equivalent of the crew shader's three rows per bone.
function drawn(data, row, v) {
  const [x, y, z] = rest(v), p = [0, 0, 0];
  for (let j = v * 4; j < v * 4 + 4; j++) {
    if (!crew.weight[j]) continue;
    const bone = row * 512 + crew.skin[j] * 12;
    for (let k = 0; k < 3; k++) {
      const o = bone + 4 * k;
      p[k] += (data[o] * x + data[o + 1] * y + data[o + 2] * z + data[o + 3]) * crew.weight[j] / 255;
    }
  }
  return p;
}

function surface(body, side, joint) {
  const suffix = side ? "R" : "L", boot = joint === "boot";
  const center = boot || joint === "glove" ? null : REST[BONES[joint + suffix]];
  const first = BONES[(boot ? "foot" : center ? "upper" : "hand") + suffix];
  const last = BONES[(boot ? "toe" : "thumb2") + suffix];
  const points = [], delta = kit.V();
  for (let v = 0; v < driver.position.length / 3; ++v) {
    const main = driver.skinIndex[4 * v], bind = driver.position.subarray(v * 3, v * 3 + 3);
    if (main < first || main > last || (center && distance(bind, center) > 0.115)) continue;
    const p = [0, 0, 0];
    for (let j = v * 4; j < v * 4 + 3; ++j) {
      const b = driver.skinIndex[j], w = driver.skinWeight[j];
      if (!w) continue;
      for (let k = 0; k < 3; k++) delta[k] = (bind[k] - REST[b][k]) * body.size[b][k];
      kit.turn(delta, body.rot[b], delta);
      for (let k = 0; k < 3; k++) p[k] += w * (body.pos[b][k] + delta[k]);
    }
    points.push(p);
  }
  return points;
}

function checkSteadyingArm(M, arm, a, i) {
  // A driver with two sound arms can carry the supported hand forward.
  // Check the whole glove in chest space, including the mirrored walk.
  const body = M.m.body, chest = M.m.frames[AT.CHEST].p, inverse = kit.qinv(kit.Q(), body.chestQ);
  const glove = surface(body, arm, "glove").map(p => kit.turn(p, inverse, kit.sub(p, p, chest)));
  expect(glove.length).toBeGreaterThan(0);
  expect(Math.min(...glove.map(p => (arm ? -1 : 1) * p[0]))).toBeGreaterThan(0.13);
  expect(Math.min(...glove.map(p => p[2]))).toBeGreaterThan(0.18);

  // Keep the hand within 15 degrees of the forearm, independent of
  // the knuckles curling. The palm target is offset from the hand bone.
  const l = body.limbs[arm], forearm = kit.sub(kit.V(), l.wrist, l.elbow);
  const hand = kit.turn(kit.V(), body.rot[l.b.hand], l.arm0);
  expect(kit.dot(kit.unit(forearm, forearm), hand)).toBeGreaterThan(Math.cos(Math.PI / 12));

  // A glove can touch the sleeve but hide the helper's whole forearm
  // from the front. Project the final elbow and wrist across the walk.
  const f = new Float64Array(31 * 12);
  f.set(a.fr.subarray(12, 24));
  bones(f, a.fin, a.leftHand, a.rightHand, null, null, null, a.tread.leg, a.fr, 96);
  const point = b => M.local(f.subarray(12 * (5 + 13 * i + b) + 9));
  const e = point(3), w = point(4);
  expect(Math.hypot(e[0] - w[0], e[1] - w[1])).toBeGreaterThan(0.08);
}

function checkArm(figures, a, i, target, surface, cupped) {
  const row = a.fig, part = crew.parts[figures.rows[row].body * 3], upper = 5 + 13 * i;
  const indices = crew.index.subarray(part.start, part.start + part.count);
  const arm = new Map();
  let gap = Infinity, fingertip = Infinity, closest = Infinity, edges = 0, distorted = 0;
  for (const v of new Set(indices)) {
    const b = crew.skin[v * 4] - upper;
    if (b < 0 || b > 7) continue;
    const p = drawn(figures.data, row, v);
    if (b <= 3) arm.set(v, p);
    else {
      closest = Math.min(closest, distance(p, target));
      for (const q of surface) {
        const d = distance(p, q);
        gap = Math.min(gap, d);
        if (b === 6) fingertip = Math.min(fingertip, d);
      }
    }
  }
  // Reject a floating hand and fingers buried in the centre of the arm.
  expect(gap).toBeLessThan(0.015);
  expect(closest).toBeGreaterThan(0.012);
  // A flat palm can pass the contact check with the fingers splayed
  // away from the bent elbow. The outer fingers must hook back to it.
  if (cupped) expect(fingertip).toBeLessThan(0.015);
  for (let n = 0; n < indices.length; n += 3) for (let k = 0; k < 3; ++k) {
    const u = indices[n + k], v = indices[n + (k + 1) % 3];
    if (u >= v || !arm.has(u) || !arm.has(v)) continue;
    const length = distance(rest(u), rest(v));
    if (length < 0.01) continue; // small folds can close completely at a bent elbow
    const ratio = distance(arm.get(u), arm.get(v)) / (a.scale * length);
    if (ratio < 0.35 || ratio > 1.9) ++distorted;
    ++edges;
  }
  expect(edges).toBeGreaterThan(100);
  expect(distorted / edges).toBeLessThan(0.005);
  expect(Math.abs(kit.wrap(a.fin[5 + 3 * i]))).toBeLessThan(1.6);
}

let modules;
beforeAll(async () => { modules = await loadModules(root); }, 30000);
it.each([
  ["gp", 100, "bruised", 1], ["club", 117, "bruised", 1],
  ["club", 117, "arm2", 1], ["club", 116, "leg", 4],
  ["gp", 115, "arm", 1], ["rot-916938", 105, "arm", 1],
  ["gp", 100, "leg", 4], ["rot-916938", 107, "leg1", 4],
])("keeps gloves under the driver's sleeve through the walk and pause on %s #%i (%s)", (course, n, condition, holds) => {
  const track = modules.parseTrack(Uint8Array.from(readFileSync(root + "assets/tracks/" + course + "/track.bin")).buffer);
  const rig = makeRig(modules, { track, layout: modules.buildWorldLayout(track), seed: course === "gp" ? 5 : 6 });
  const { cl, rd, cc, ctx } = rig, M = rd.medical, F = cl.figures;
  F.load = () => false;
  crash(rig, n, { ...crashKind(n), pose: "on wheels", level: 2, hurt: HURT[condition], fire: false, worldFire: false, player: true, two: false });
  const tick = () => {
    cc.timeSec = ctx.timeSec += 1 / 30;
    ctx.runOver = ctx.timeSec > 1;
    cl.update(1 / 30, cc);
    rd.update(1 / 30, ctx);
  };
  for (let t = 0; t < 420 && !M.live; ++t) tick();
  expect(M.live).toBeTruthy();
  const walk = M.shots.findIndex(s => s.name === "away" || s.name === "to the medical car");
  expect(walk).toBeGreaterThan(0);
  M.k = walk - 1;
  M._next();
  F.ready = true;
  F.parts = crew.parts;
  const frameCount = Math.floor((M.d - .15) * 30);
  let stopped = 0, moving = 0;
  for (let t = 1; t <= frameCount; t++) {
    tick();
    // Check real palms at speed, as they slow and during the final pause.
    if (t <= 50 ? t % 12 !== 2 : t < frameCount - 120 || (frameCount - t) % 15) continue;
    expect(M.k).toBe(walk);
    expect(M.m.props.helmet.on && M.m.props.helmet.f === AT.HEAD).toBe(true);
    if (HURT[condition].leg) {
      // At GP #100 the route rises by 25 cm. A stale footprint used to
      // pull the bent knee and boot through the road as the group climbed.
      const m = M.m, side = HURT[condition].leg - 1;
      const raised = surface(m.body, side, "boot");
      expect(raised.length).toBeGreaterThan(30);
      expect(Math.min(...raised.map(([x, y, z]) => y - m.ground(x, z)))).toBeGreaterThan(.035);
      expect(m.body.pelvis[1] - m.ground(m.x, m.z)).toBeGreaterThan(.89);
    }
    if (M.m.speed > .45) moving++;
    if (M.m.speed < .01 && !M.go) stopped++;
    let checked = 0;
    for (const p of M.bodies.list) for (let i = 0; i < 2; i++) {
      if (!p.hands[i].on) continue;
      const side = p.name0 === "m1" ? 0 : 1, wrist = i === side;
      const arm = M._i(side), body = M.m.body;
      expect(arm + 1).not.toBe(HURT[condition].arm);
      checkArm(F, p.actor, M._i(i), body.limbs[arm][wrist ? "wrist" : "elbow"], surface(body, arm, wrist ? "hand" : "fore"), HURT[condition].arm);
      if (condition === "bruised") checkSteadyingArm(M, arm, p.actor, M._i(i));
      checked++;
    }
    expect(checked).toBe(holds);
  }
  expect(moving).toBeGreaterThanOrEqual(4);
  expect(stopped).toBeGreaterThanOrEqual(4);
}, 30000);
