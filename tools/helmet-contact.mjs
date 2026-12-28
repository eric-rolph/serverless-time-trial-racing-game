#!/usr/bin/env node
// node tools/helmet-contact.mjs fresh.json [--extra]
// Sample the rendered glove bones against the shell in both cockpit orientations.
// Run in the shared queue. No display, network or physics change is needed.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { makeRig, loadModules, crashKind, measure } from "./crew_clip.mjs";
import { HURT } from "./medic_clip.mjs";
import { AT } from "../worker/public/js/driver-figure.js";
import * as figures from "../worker/public/js/crew-figures.js";
import { soles } from "./gait_check.mjs";

const file = name => readFileSync(new URL(name, import.meta.url));
const root = fileURLToPath(new URL("../", import.meta.url));
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = ([x, y, z], [a, b, c]) => [y*c - z*b, z*a - x*c, x*b - y*a];
const norm = v => Math.hypot(...v);
const out = process.argv[2];
assert.ok(out && !out.startsWith("-"), "Supply a new path for the report.");

// The in-game helmet uses the first mesh and its local car.js transform.
// Cast rays from inside it and keep the outermost triangle in each direction.
// The distance is radial, so an oblique miss can exceed the shortest distance.
function shell(glb) {
  const length = glb.readUInt32LE(12);
  const doc = JSON.parse(glb.subarray(20, 20 + length));
  const part = doc.meshes[0].primitives[0];
  function read(index, Type, size) {
    const a = doc.accessors[index], view = doc.bufferViews[a.bufferView];
    assert.equal(a.componentType, Type === Float32Array ? 5126 : 5123);
    assert(!view.byteStride || view.byteStride === size * Type.BYTES_PER_ELEMENT);
    const offset = length + 28 + (view.byteOffset ?? 0) + (a.byteOffset ?? 0);
    return new Type(glb.buffer, glb.byteOffset + offset, a.count * size);
  }
  const p = read(part.attributes.POSITION, Float32Array, 3), ix = read(part.indices, Uint16Array, 1);
  const c = Math.cos(.05), s = Math.sin(.05), scale = 1.06;
  const center = [0, .024 + c * .02 * scale, .004 + s * .02 * scale];
  const vertex = i => {
    const x = p[i*3], y = p[i*3+1] - .02, z = p[i*3+2];
    return [scale * x, scale * (c*y - s*z), scale * (c*z + s*y)];
  };
  // inv([a b c]) d gives the unnormalised barycentric weights for ray d.
  // The reciprocal of their sum gives the intersection distance.
  const inv = [];
  for (let i = 0; i < ix.length; i += 3) {
    const a = vertex(ix[i]), b = vertex(ix[i+1]), c = vertex(ix[i+2]);
    const u = cross(b, c), det = dot(a, u);
    if (Math.abs(det) > 1e-12) inv.push(...[...u, ...cross(c, a), ...cross(a, b)].map(x => x / det));
  }
  const f = new Float64Array(inv);
  function gap(point) {
    const d = sub(point, center), l = norm(d), x = d[0]/l, y = d[1]/l, z = d[2]/l;
    let min = Infinity;
    for (let i = 0; i < f.length; i += 9) {
      const a = f[i]*x + f[i+1]*y + f[i+2]*z;
      if (a < 0 || a > min) continue;
      const b = f[i+3]*x + f[i+4]*y + f[i+5]*z;
      if (b < 0 || a+b > min) continue;
      const c = f[i+6]*x + f[i+7]*y + f[i+8]*z;
      if (c >= 0 && a+b+c < min) min = a+b+c;
    }
    return Number.isFinite(min) ? l - 1/min : null;
  }
  return { center, gap };
}

const helmet = shell(file("../worker/public/models/f1_helmet.glb"));
const modules = await loadModules(root);
const tracks = ["gp", "club"].map(name => {
  const track = modules.parseTrack(Uint8Array.from(file("../assets/tracks/" + name + "/track.bin")).buffer);
  return { name, track, layout: modules.buildWorldLayout(track) };
});
const extra = process.argv.includes("--extra");
const cases = extra
  ? [[1, 118, "back"], [0, 129, "back"], [1, 124, "trapped"], [0, 132, "trapped"],
     [1, 114, "unconscious"], [0, 120, "unconscious"]]
  : [[0, 100, "back"], [1, 109, "back"], [0, 106, "trapped"], [1, 112, "trapped"],
     [0, 100, "unconscious"], [1, 109, "unconscious"]];

function test([i, n, name], fps) {
  const rig = makeRig(modules, { ...tracks[i], seed: 5 + i });
  const kind = { ...crashKind(n * 2), pose: "on wheels", level: 2, hurt: HURT[name], fire: false,
    worldFire: false, two: false, player: true, fps };
  const F = new Float64Array(31 * 12), last = new Map();
  const plants = new Map(), feet = new Float64Array(24);
  const r = { n, name, fps, poses: 0, missing: 0, near: 0, facing: 0, reverse: 0, clear: 0, deep: 0, drift: 0,
    touch: 0, covered: 0, jumps: 0, peak: 0, angle: 0, grip: 0, hands: {}, rails: {}, walking: {} };
  let shot;
  const report = measure(rig, n, { kind, seconds: 66, every: 1 / fps, each(clock) {
    const S = rig.rd.medical;
    if (!S.live || !S.m || !["the lift", "onto the stretcher", "strapped", "carried"].includes(S.shot?.name)) return;
    if (S.shot.name !== shot) { last.clear(); shot = S.shot.name; (r.begin ??= {})[shot] = +(clock - S.t).toFixed(4); }
    const H = S.m.frames[AT.HELMET], object = S.m.props.helmet;
    let support = false, touch = false;
    for (const p of S.people) {
      const a = p.actor;
      if (!p.used || !a?.active || !a.posed || !a.shown) continue;
      F.set(a.fr.subarray(12, 24));
      figures.bones(F, a.fin, a.leftHand, a.rightHand, null, null, null, a.tread.leg, a.fr, 96);
      for (let k = 0; k < 2; ++k) {
        const side = 1 - 2*k, id = p.name0 + k, h = p.hands[S.at.side < 0 ? 1-k : k];
        const pose = k ? a.rightHand : a.leftHand;
        const pos = (joint, x, y) => {
          const b = (9 + 13*k + joint) * 12;
          return [0,1,2].map(j => F[b+9+j] + F[b+j]*x + F[b+3+j]*y);
        };
        const tip = pos(2, 0, -.038), prev = last.get(id);
        let stance;
        if ((shot === "strapped" || shot === "carried") && h.on && p.inner != null && h.shape === "GRIP") {
          const G = a.tread;
          const round = v => +v.toFixed(4);
          stance = [a.fr[106], G.up, G.soft, G.high, G.short, G.blend, G.walk, G.more, ...a.fin.slice(11,18)].map(round);
          const grips = shot === "carried" ? r.walking : r.rails;
          const rail = grips[id] ??= { n: 0, held: 0, total: 0, worst: 0, jump: 0 };
          // The grip centre is 55 mm along the palm. The rail runs along
          // the bed, so measure distance to its axis as well as drift from
          // the nominal hold. Keep the wrist measurement independent.
          const center = pos(0, 0, -.055), delta = sub(S.local(center), h.at);
          const miss = norm(delta), seat = [0, 0, 0];
          // Use the same transform as the rendered kit, including bank and pitch.
          S.m.frames[AT.OTHER].into(seat, center);
          const along = Math.abs(seat[2]) - .76;
          const dist = Math.hypot(Math.abs(seat[0]) - .285, seat[1] + .055,
            Math.max(0, Math.abs(along) - .15));
          rail.totalGap = (rail.totalGap ?? 0) + dist;
          if (dist > (rail.maxGap ?? 0)) {
            rail.maxGap = dist; rail.atGap = +S.t.toFixed(3); rail.offset = delta.map(round);
            rail.help = p.help.map(round); rail.height = stance.slice(0, 7);
          }
          rail.maxDrift = Math.max(rail.maxDrift ?? 0, miss);
          rail.near = (rail.near ?? 0) + (dist <= .042 ? 1 : 0);
          if (shot === "strapped") {
            // Measure the rendered boots, including the bottom of the squat.
            // Testing only walking poses can miss a planted foot sliding.
            soles(figures, a, feet);
            if (!plants.has(id)) plants.set(id, feet.slice());
            const origin = plants.get(id);
            for (const start of [0, 12]) {
              let low = Infinity;
              for (let j = start; j < start + 12; j += 3) {
                const ground = rig.rd.ground(feet[j], feet[j+2]);
                low = Math.min(low, feet[j+1] - ground);
                const drift = Math.hypot(feet[j] - origin[j], feet[j+2] - origin[j+2]);
                rail.slide = Math.max(rail.slide ?? 0, drift);
              }
              rail.low = Math.min(rail.low ?? Infinity, low);
              rail.high = Math.max(rail.high ?? -Infinity, low);
            }
          }
          const wrist = S.local(pos(0, 0, 0));
          const d = norm(sub(wrist, h.at));
          if (d > rail.worst) {
            rail.worst = d; rail.time = +S.t.toFixed(3);
            rail.shift = sub(wrist, h.at).map(round);
          }
          rail.n++; rail.total += d;
          if (d <= .075) rail.held++;
          const jump = prev?.stance && Math.abs(stance[0] - prev.stance[0]);
          if (jump > rail.jump) { rail.jump = jump; rail.at = +S.t.toFixed(3); }
        }
        if (prev) {
          const rate = Math.max(...pose.map((x, j) => Math.abs(x - prev.pose[j]))) * fps;
          if (rate > 18) r.jumps++;
          const speed = norm(sub(tip, prev.tip)) * fps;
          if (speed > r.peak) {
            r.peak = speed;
            r.fastest = { id, shot, time: +S.t.toFixed(4), gap: +(S.t - prev.t).toFixed(5),
              tip: tip.map(x => +x.toFixed(4)), before: prev.tip.map(x => +x.toFixed(4)),
              legs: stance, beforeLegs: prev.stance, base: [prev.y, +p.y.toFixed(4), prev.hip, +a.fr[10].toFixed(4)],
              hand: h.shape, progress: +h.t.toFixed(3), angles: Array.from(h.now, v => +v.toFixed(3)),
              beforeAngles: prev.angles, wrist: pos(0, 0, 0).map(v => +v.toFixed(3)), beforeWrist: prev.wrist };
          }
          r.angle = Math.max(r.angle, rate);
        }
        last.set(id, { tip, stance, t: S.t, y: +p.y.toFixed(4), hip: +a.fr[10].toFixed(4), pose: [...pose], angles: Array.from(h.now, v => +v.toFixed(3)),
          wrist: pos(0, 0, 0).map(v => +v.toFixed(3)) });
        r.poses++;
        if (h.shape === "GRIP" && h.on && h.t >= 1 && pose[2] > .84 && pose[3] > 1.01) r.grip++;
        if (p.name0 !== (shot === "strapped" ? "doc" : "aid") || h.shape !== "FLAT" ||
            !h.on || h.t < .98 || !object.on || object.f !== AT.HEAD) continue;
        const local = point => { const v = [0, 0, 0]; H.into(v, point); return v; };
        const palm = local(pos(0, 0, -.055)), pad = local(pos(0, -side*.019, -.055));
        const inside = sub(pad, palm), aim = sub(helmet.center, palm);
        const cosine = dot(inside, aim) / norm(inside) / norm(aim);
        const gap = helmet.gap(pad);
        if (gap == null) { r.missing++; continue; }
        const knuckle = helmet.gap(local(pos(1, -side*.015, -.017)));
        const fingertip = helmet.gap(local(pos(2, -side*.01, -.025)));
        const minGap = Math.min(gap, knuckle ?? 0, fingertip ?? 0);
        const name = shot + "/" + id;
        const hand = r.hands[name] ??= { n: 0, facing: 0, deep: 0, drift: 0, close: 0, total: 0, worst: 0, moment: 0 };
        ++hand.n;
        hand.total += Math.round(1000 * gap);
        if (Math.abs(gap) < .042) hand.close++;
        if (cosine > .65) hand.facing++;
        if (gap > (hand.outer ?? 0)) {
          hand.outer = +gap.toFixed(4); hand.outerTime = +S.t.toFixed(4);
          hand.outerPose = Array.from(pose, x => +x.toFixed(3));
          hand.outerPad = pad.map(x => +x.toFixed(4));
        }
        if (gap > .075) hand.drift++;
        if (minGap < -.04) ++hand.deep;
        if (minGap < hand.worst) {
          hand.worst = +minGap.toFixed(4);
          hand.moment = +S.t.toFixed(3);
          hand.pad = pad.map(x => +x.toFixed(3));
          hand.pose = Array.from(pose, x => +x.toFixed(3));
          const vec = v => v.map(x => +x.toFixed(3));
          hand.wrist = vec(local(pos(0, 0, 0)));
          hand.target = vec(local(pos(0, 0, -.055)));
          hand.straight = vec(local(pos(-1, 0, -.29)));
          hand.tip = vec(local(pos(2, -side*.01, -.025)));
          hand.elbow = vec(local(pos(-1, 0, 0)));
          hand.gaps = [gap,knuckle,fingertip].map(x => x == null ? null : +x.toFixed(3));
        }
        support = true;
        r.near++;
        if (cosine > .65) r.facing++;
        if (cosine < 0) r.reverse++;
        if (Math.abs(gap) < .042) r.clear++;
        if (minGap < -.040) r.deep++;
        if (gap > .075) r.drift++;
        if (cosine > .32 && Math.abs(gap) < .054) touch = true;
      }
    }
    if (support && !touch) {
      (r.unsupported ??= []).push([shot, +S.t.toFixed(3)]);
    }
    if (support) r.covered++;
    if (touch) r.touch++;
  } });
  r.events = report.faults.filter(e => /the lift|onto the stretcher|strapped|carried/.test(e.who) && e.group !== "driver alone");
  return r;
}

const rows = [];
for (const fps of extra ? [24, 45, 72] : [30, 48, 60]) {
  const set = cases.map(c => test(c, fps));
  rows.push(...set);
  const sum = k => set.reduce((n, r) => n + r[k], 0);
  assert(sum("near") && sum("grip") && sum("covered"), "Incomplete rescue");
  console.log(fps, "Hz", { glovedFrames: sum("poses"), palms: sum("near"), facing: sum("facing"),
    within42mm: sum("clear"), deep: sum("deep"), missing: sum("missing"), jumps: sum("jumps"),
    grabs: sum("grip"), supportingFrames: sum("touch"), requestedFrames: sum("covered") });
}
writeFileSync(out, JSON.stringify(rows, null, 2) + "\n", { flag: "wx" });

// Guard each shot separately. A successful hand-off must not mask poor
// support in the cockpit. Rates are thresholds on these fixtures only.
const faults = [];
const requireContact = (ok, where, why) => { if (!ok) faults.push(where + ": " + why); };
for (const r of rows) {
  const where = r.name + "-" + r.n + "@" + r.fps;
  requireContact(r.near > 0 && r.covered > 0 && r.poses > 0 && r.grip > 0, where, "missing poses");
  requireContact(!r.reverse && !r.missing && !r.jumps, where, "reversed palm, missed shell or angle jump");
  requireContact(r.peak <= 7.5 && Number.isFinite(r.angle), where, "fingertip discontinuity");
  requireContact(r.events.length === 0, where, "collision");
  requireContact(r.touch >= .98 * r.covered, where, "both hands out of reach");
  for (const shot of ["the lift", "onto the stretcher"]) {
    if (shot === "onto the stretcher" && r.name === "unconscious") continue;
    const hands = Object.entries(r.hands).filter(([key]) => key.startsWith(shot + "/"));
    requireContact(hands.length === 2, where, "missing hand during " + shot);
    for (const [id, hand] of hands) {
      requireContact(hand.n >= (shot === "the lift" ? 5 : 4) * r.fps, where, id + " shortened hold");
      requireContact(hand.worst >= -.035, where, id + " passed through the shell");
    }
  }
  for (const [shot, group] of [["lift", r.rails], ["carry", r.walking]]) {
    if (shot === "lift" && r.name === "unconscious") continue; // Rapid removal cuts straight to transport.
    requireContact(Object.keys(group).length === 4, where, shot + " missing bearer");
    for (const [id, rail] of Object.entries(group)) {
      requireContact(rail.n >= 2 * r.fps && Number.isFinite(rail.totalGap), where, id + " incomplete " + shot);
      if (shot === "lift") {
        requireContact(rail.low >= -.02 && rail.high <= .02 && rail.slide <= .03,
          where, id + " lost a planted boot");
      }
      requireContact(rail.maxGap <= .042 && rail.maxDrift <= .06, where, id + " lost the " + shot + " grip");
      requireContact(rail.jump * r.fps <= .95, where, id + " hip jump in " + shot);
    }
  }
}
for (const shot of ["the lift", "onto the stretcher"]) {
  const hands = rows.flatMap(r => Object.entries(r.hands)
    .filter(([key]) => key.startsWith(shot + "/")).map(([, h]) => h));
  const total = key => hands.reduce((n, h) => n + h[key], 0);
  const n = total("n");
  requireContact(n > 0 && total("close") >= .90*n && total("facing") >= .94*n, shot, "palm alignment");
  requireContact(total("deep") <= .003*n && total("drift") <= .01*n, shot, "glove depth or drift");
}
assert.deepEqual(faults, [], "Glove and stretcher contacts\n" + faults.join("\n"));
