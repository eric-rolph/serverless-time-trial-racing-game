// Test the actual wrist and helper contact throughout assisted exits.
// Run from the repo root. This includes previously troublesome wheels,
// sloping cars, the car on its side and both directions of support.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { crashKind, loadModules, makeRig, measure } from "./crew_clip.mjs";
import { HURT } from "./medic_clip.mjs";

const root = new URL("../", import.meta.url);
const m = await loadModules(fileURLToPath(root));
const tests = [
  ["gp", 100, "leg", "nose up"],
  ["club", 116, "leg", "on wheels"],
  ["gp", 115, "dizzy", "on wheels"],
  ["gp", 115, "leg", "on its side"],
  ["gp", 116, "leg1", "nose up"],
  ["gp", 117, "dizzy", "against a rail"],
  ["club", 121, "leg1", "against a rail"],
  ["club", 127, "leg1", "upside down"],
  ["club", 109, "arm", "on wheels"],
  ["gp", 100, "bruised", "on wheels"],
  ["club", 124, "leg", "upside down"],
  ["gp", 111, "leg", "against a rail"],
  // The left and right escort cases also run in the full hand-reach suite.
  ["club", 117, "arm2", "nose up", 48],
  ["gp", 108, "arm2", "against a rail", 48],
  ["club", 110, "arm", "on wheels"],
  ["club", 125, "leg1", "on its side"],
  ["club", 116, "arm", "on its side"],
  ["club", 126, "bruised", "against a rail", 48],
  ["gp", 119, "bruised", "nose up"],
  ["club", 111, "bruised", "on wheels"],
];
const precision = v => +v.toFixed(4);
const vec = a => Array.from(a, precision);
const heldShots = new Set(["under the arms", "out by himself", "over the side", "away", "to the medical car"]);
const rigs = new Map();
function prepare(circuit) {
  if (!rigs.has(circuit)) {
    const bytes = readFileSync(new URL("assets/tracks/" + circuit + "/track.bin", root));
    const track = m.parseTrack(Uint8Array.from(bytes).buffer);
    rigs.set(circuit, { track, layout: m.buildWorldLayout(track), seed: circuit === "club" ? 6 : 5 });
  }
  return makeRig(m, rigs.get(circuit));
}
function wrist(C, index, point) {
  const off = (5 + 3 * index) * 7;
  const tip = [0, 1, 2].map(j => C[off + j] + (C[off + 3 + j] - C[off + j]) * .29 / .23);
  const shoulder = [0, 1, 2].map(j => C[off - 7 + j]);
  const gap = a => Math.hypot(...a.map((v, j) => v - point[j]));
  const miss = gap(tip);
  assert.ok(Number.isFinite(miss));
  return { miss, tip, shoulder, span: gap(shoulder) };
}
function sample([circuit, n, hurt, pose, fps]) {
  const rig = prepare(circuit);
  const kind = { ...crashKind(n * 2), pose, level: 2, hurt: HURT[hurt], two: false, player: true, worldFire: false, fire: false };
  if (fps) kind.fps = fps;
  const id = [circuit, n, hurt, kind.fps].join("/");
  const holds = {}, detail = {};
  let walking = 0, contact = 0, seen = 0;
  let resting = 0, supported = 0, base = null, drift = 0;
  const result = measure(rig, n, { kind, seconds: 62, every: 1 / kind.fps, each(t, dt) {
    const M = rig.rd.medical, shot = M?.shot?.name;
    if (!M?.live || !M?.m || !heldShots.has(shot)) return;
    seen++;
    let paired = 0, helpers = 0;
    for (const p of M.bodies.list) {
      const C = M.bodies.C[p.id];
      let hands = 0;
      for (let i = 0; i < 2; ++i) {
        const h = p.hands[i];
        if (!h.on || h.t < 1) continue;
        const { miss, tip, shoulder, span } = wrist(C, i, h.at);
        const total = holds[shot] ??= { held: 0, lost: 0 };
        ++total.held;
        if (miss <= .06) { ++hands; continue; }
        ++total.lost;
        const key = [shot, p.name0, i].join("/");
        const s = detail[key] ??= { frames: 0, first: precision(M.t), max: 0 };
        ++s.frames;
        s.last = precision(M.t);
        if (miss > s.max) Object.assign(s, {
          max: precision(miss), time: precision(M.t), span: precision(span),
          goal: vec(h.at), tip: vec(tip), shoulder: vec(shoulder), root: vec([p.x, p.y, p.z, p.yaw]),
        });
      }
      if (hands && ["m1", "m2"].includes(p.name0) && p.used && p.shown && p.actor?.posed) {
        helpers++;
        if (hands === 2) paired++;
      }
    }
    if (shot === "away" || shot === "to the medical car") {
      assert.ok(M.m.props.helmet.on && !M.actor.st.seated && !M.hidden, id + " unexpected change of posture or helmet");
      if (M.t > M.d - 1.6) {
        resting += dt;
        const stop = [M.m.x, M.m.z];
        if (!base) base = stop;
        drift = Math.max(drift, Math.hypot(stop[0] - base[0], stop[1] - base[1]));
        const both = hurt === "leg" || hurt === "leg1" || hurt === "dizzy";
        if ((both ? paired === 2 : helpers > 0) && !M.go && M.m.speed < .02) supported += dt;
      }
    }
    if (shot === "away" && ["leg", "leg1"].includes(hurt)) {
      walking += dt;
      if (paired === 2) contact += dt;
    }
  } });
  const hits = result.faults.filter(f => f.group !== "driver alone" && (hurt === "arm2" || [...heldShots].some(s => f.who.includes(s))))
    .map(f => ({ who: f.who, what: f.what, depth: precision(f.deep), from: precision(f.from), last: precision(f.last) }));
  const gaps = Object.fromEntries(Object.entries(holds).map(([k, v]) => [k, precision(v.lost / v.held)]));
  const connected = walking > 0 ? precision(contact / walking) : null;
  const summary = { id, seen, seconds: precision(walking), connected, resting: precision(resting), supported: precision(supported), drift: precision(drift), gaps, hits };
  console.log(JSON.stringify(summary));
  if (process.argv.includes("--details")) console.log(JSON.stringify({ id, detail }));
  return { ...summary, holds, walking, contact };
}
const runs = tests.map(sample);
assert.equal(runs.length, 20);
assert.equal(runs.filter(r => r.resting > 1.4).length, tests.length, "Missing pause after escort");
assert.ok(runs.every(x => x.seen > 0), "Missing rescue action");
for (const r of runs) {
  assert.deepEqual(r.hits, [], r.id + " crew clearance");
  const solo = r.id.includes("/bruised/");
  const steps = [[solo ? "out by himself" : "under the arms", solo ? .04 : .20], ["over the side", .16]];
  assert.ok(r.supported > .99 * r.resting && r.drift < .02, r.id + " lost support or moved during pause");
  for (const [name, limit] of steps) {
    const c = r.holds[name];
    assert.ok(c?.held && c.lost <= c.held * limit, r.id + " " + name);
  }
  if (/\/leg1?\//.test(r.id)) {
    assert.ok(r.walking > 6 && r.contact > .99 * r.walking, r.id + " left without both helpers");
  }
}
