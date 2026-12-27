import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { crashKind, loadModules, makeRig, measure } from "../../tools/crew_clip.mjs";
import { HURT } from "../../tools/medic_clip.mjs";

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
