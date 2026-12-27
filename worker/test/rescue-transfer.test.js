import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { crashKind, loadModules, makeRig, measure } from "../../tools/crew_clip.mjs";
import { HURT } from "../../tools/medic_clip.mjs";
import { AT } from "../public/js/driver-figure.js";
import { _test } from "../public/js/driver-scene.js";

const { HALO } = _test;
const root = fileURLToPath(new URL("../../", import.meta.url));
const gap = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

async function play(circuit, n, injury, seconds, observe) {
  const m = await loadModules(root);
  const file = readFileSync(new URL("../../assets/tracks/" + circuit + "/track.bin", import.meta.url));
  const track = m.parseTrack(Uint8Array.from(file).buffer);
  const rig = makeRig(m, { track, layout: m.buildWorldLayout(track), seed: circuit === "gp" ? 5 : 6 });
  const kind = { ...crashKind(n * 2), pose: "on wheels", level: 2, fps: 30,
    hurt: HURT[injury], fire: false, worldFire: false, two: false, player: true };
  return measure(rig, n, { kind, seconds, every: 1 / kind.fps, each(time, dt) {
    const s = rig.rd.medical;
    if (s.live && s.m && s.shot) observe(s, s.m.body, dt);
  } });
}

function points(body) {
  const joints = [body.pelvis];
  for (const l of body.limbs) joints.push(l.kneeAt, l.ankle, l.wrist);
  return joints.map(p => [...p]);
}

for (const [circuit, n, injury] of [["gp", 100, "leg"], ["club", 109, "arm"]]) {
  it(`keeps the ${injury} transfer continuous over the sill and steps down in two beats`, async () => {
    let before, first, last, previous, kneeSpeed = 0, shortest = Infinity, overlap = 0, seen = 0;
    const report = await play(circuit, n, injury, 38, (s, body, dt) => {
      if (s.shot.name === "under the arms") before = points(body);
      if (s.shot.name !== "over the side") return;
      seen += dt;
      first ??= points(body);
      const heights = body.limbs.map(l => {
        const [x, y, z] = s.local(l.sole);
        shortest = Math.min(shortest, gap(l.ankle, l.hip));
        return y - s.ground(x, z);
      });
      if (s.t > 4.5 && heights.every((y, i) => !s.m.feet[i].done && y > .035)) overlap += dt;
      const knees = body.limbs.map(l => [...l.kneeAt]);
      if (previous) for (let i = 0; i < 2; i++) kneeSpeed = Math.max(kneeSpeed, gap(knees[i], previous[i]) / dt);
      previous = knees;
      last = heights;
    });
    expect(seen).toBeGreaterThan(7.9);
    expect(before).toBeDefined();
    expect(Math.max(...before.map((v, i) => gap(v, first[i])))).toBeLessThan(.045);
    expect(shortest).toBeGreaterThan(.24);
    expect(kneeSpeed).toBeLessThan(2.5);
    expect(overlap).toBeLessThan(.36);
    expect(Math.abs(last[0])).toBeLessThan(.035);
    if (injury === "leg") expect(last[1]).toBeGreaterThan(.10);
    else expect(Math.abs(last[1])).toBeLessThan(.035);
    expect(report.faults.filter(f => f.group !== "driver alone" && f.who.includes("over the side"))).toEqual([]);
  }, 60000);
}

// Measure the actual solved limbs, independently of the foot and wrist targets.
// Signed distance between a sampled limb capsule and the nearest rail.
function railGap(car, from, to, radius) {
  const a = [0, 0, 0], b = [0, 0, 0];
  car.into(a, from);
  car.into(b, to);
  let nearest = Infinity;
  for (let i = 0; i <= 10; ++i) {
    const u = i / 10;
    const x = Math.abs(a[0] + (b[0] - a[0]) * u), y = a[1] + (b[1] - a[1]) * u, z = a[2] + (b[2] - a[2]) * u;
    for (let j = 1; j < HALO.length; ++j) {
      const [z0, x0, y0] = HALO[j - 1], [z1, x1, y1] = HALO[j];
      const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
      const k = Math.max(0, Math.min(1,
        ((x - x0) * dx + (y - y0) * dy + (z - z0) * dz) / (dx * dx + dy * dy + dz * dz)));
      nearest = Math.min(nearest, Math.hypot(x - x0 - k * dx, y - y0 - k * dy, z - z0 - k * dz));
    }
  }
  return nearest - radius - .028;
}

for (const [circuit, n, injury] of [["gp", 100, "back"], ["club", 109, "unconscious"]]) {
  it(`lifts the driver through the opening in the halo (${injury})`, async () => {
    let seen = 0, clearance = Infinity, short = 0, heel = 0;
    const report = await play(circuit, n, injury, 35, (s, body, dt) => {
      if (s.shot.name !== "the lift") return;
      const car = s.m.frames[AT.CAR];
      seen += dt;
      heel = Infinity;
      for (const l of body.limbs) {
        const p = [0, 0, 0];
        car.into(p, l.ankle);
        heel = Math.min(heel, p[1]);
        short = Math.max(short, l.legShort);
        clearance = Math.min(clearance,
          railGap(car, l.hip, l.kneeAt, .075), railGap(car, l.kneeAt, l.ankle, .054),
          railGap(car, l.ankle, body.pos[l.b.toe], .049), railGap(car, l.wrist, l.elbow, .047));
      }
    });
    expect(seen).toBeGreaterThan(6.8);
    expect(heel).toBeGreaterThan(.82);
    expect(short).toBeLessThan(.025);
    expect(clearance).toBeGreaterThan(-.012);
    expect(report.faults.filter(f => f.group !== "driver alone" && f.who.includes("the lift"))).toEqual([]);
  }, 60000);
}
