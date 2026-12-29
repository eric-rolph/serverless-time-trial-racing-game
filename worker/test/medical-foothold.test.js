import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { crashKind, loadModules, makeRig, measure, Person, readPerson } from "../../tools/crew_clip.mjs";
import { HURT } from "../../tools/medic_clip.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));

// Check the boots on the drawn skeleton. The hand solver and path planner
// see the requested pose, before the final stride has placed either foot.
for (const [n, pose] of [[121, "on wheels"], [123, "against a rail"]]) {
  it(`keeps the uphill reach and the backward panel carry clear on GP ${n}`, async () => {
    const m = await loadModules(root);
    const track = m.parseTrack(Uint8Array.from(readFileSync(new URL(
      "../../assets/tracks/gp/track.bin", import.meta.url))).buffer);
    const rig = makeRig(m, { track, layout: m.buildWorldLayout(track), seed: 5 });
    rig.cl.figures.load = () => false; // no picture loader in the CPU rig
    const kind = { ...crashKind(n * 2), pose, level: 2, fps: 60, hurt: HURT.trapped,
      fire: false, worldFire: false, two: false, player: true };
    const drawn = new Person();
    let planted = 0, walking = 0, resumed = 0, retreat = 0, held = 0;
    const report = measure(rig, n, { kind, seconds: 27, every: 1 / kind.fps, each(t, dt) {
      const s = rig.rd.medical;
      if (s.shot?.name === "his legs are stuck" && n === 121) {
        const p = s.cast.get("m2");
        if (!p?.shown || !p.actor?.posed || p.actor.zeroed || !p.arrived || !p.hands[0].on) return;
        if (p.actor.tread.going) walking += dt;
        else planted += dt;
      }
      if (s.shot?.name !== "cut free" || s.t < 4.7) return;
      const other = s.cast.get("m2");
      if (other?.shown && other.back && other.actor?.tread.going) resumed += dt;
      const p = s.cast.get("m1");
      if (!p?.shown || !p.actor?.posed || p.actor.zeroed) return;
      retreat = Math.max(retreat, -p.x);
      const { C } = readPerson(rig.cl, p.actor, drawn);
      if (p.hands.every((h, i) => {
        if (!h.on || h.t < 1) return false;
        const j = (5 + 3 * (s.at.side > 0 ? i : 1 - i)) * 7;
        const wrist = s.local([0, 1, 2].map(k => C[j + k] + (C[j + 3 + k] - C[j + k]) * .29 / .23));
        return Math.hypot(...wrist.map((x, k) => x - h.at[k])) < .06;
      })) held += dt;
    } });
    expect(report.faults.filter(f => f.group !== "driver alone")).toEqual([]);
    if (n === 121) {
      expect(planted).toBeGreaterThan(4);
      expect(walking).toBe(0);
      expect(resumed).toBeGreaterThan(0.5); // free to walk in the next shot
    }
    // Keep the full retreat where there is space, with both hands on
    // the piece throughout the slower withdrawal beside the barrier.
    expect(retreat).toBeGreaterThan(n === 121 ? 1.8 : 1.6);
    expect(held).toBeGreaterThan(2.4);
  }, 60000);
}
