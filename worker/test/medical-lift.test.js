import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { it, expect } from "vitest";
import { loadModules, makeRig, measure, crashKind, Person, readPerson } from "../../tools/crew_clip.mjs";
import { HURT } from "../../tools/medic_clip.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const at = (C, o, u) => [0,1,2].map(i => C[o+i] + u * (C[o+3+i] - C[o+i]));
const gap = (a, b) => Math.hypot(a[0]-b[0], a[1]-b[1], a[2]-b[2]);

// Inspect the actual limb matrices, separately from the capsules used
// when planning where each member of the crew can stand.
for (const [n, pose, seconds] of [[133, "against a rail", 29], [139, "upside down", 38], [127, "on wheels", 39]]) {
  it(`keeps the whole crew in position during ${pose} rescue #${n}`, async () => {
    const lift = n !== 127, circuit = lift ? "club" : "gp";
    const m = await loadModules(root);
    const track = m.parseTrack(Uint8Array.from(readFileSync(new URL(
      "../../assets/tracks/" + circuit + "/track.bin", import.meta.url))).buffer);
    const rig = makeRig(m, { track, layout: m.buildWorldLayout(track), seed: lift ? 6 : 5 });
    const kind = { ...crashKind(n * 2), pose, level: 2, fps: 60,
      hurt: lift ? HURT.unconscious : HURT.dead, fire: false, worldFire: false, two: false, player: true };
    const drawn = new Person();
    let visible = 0, connected = 0, peak = 0, both = 0;
    let corrections;
    const result = measure(rig, n, { kind, seconds, every: 1 / 30, each(t, dt) {
      const s = rig.rd.medical;
      if (s.shot?.name !== (lift ? "the lift" : "they stop")) return;
      const p = s.people.find(q => q.name0 === (lift ? "aid" : "f1") && q.used && q.shown && q.actor?.posed);
      if (!p || p.actor.zeroed) return;
      visible += dt;
      const { C } = readPerson(rig.cl, p.actor, drawn);
      const head = s.local(at(C, 0, .5));
      peak = Math.max(peak, gap(head, at(s.bodies.C[p.id], 0, .5)));
      if (lift && p.hands.every(h => s.holdsHelmet(h) && h.shell?.every(Number.isFinite))) {
        both += dt;
        corrections = p.hands.map(h => h.shell);
      }
      if (lift && p.hands.some((h, i) => {
        if (!h.on || h.t < 1) return false;
        // The visible wrist is 29 cm along the forearm in the bind pose.
        const arm = s.at.side < 0 ? 1 - i : i;
        const wrist = s.local(at(C, (5 + arm * 3) * 7, .29 / .23));
        return gap(wrist, h.at) < .06;
      })) connected += dt;
    } });
    expect(visible).toBeGreaterThan(lift ? 6.8 : 4.7);
    expect(peak).toBeLessThan(.02);
    if (lift) {
      expect(connected / visible).toBeGreaterThan(.98);
      expect(both / visible).toBeGreaterThan(.98);
      // measure() resets the rescue even if the scene is interrupted.
      // Neither wrist should inherit a correction from the past helmet.
      expect(corrections[0]).not.toBe(corrections[1]);
      for (const delta of corrections) expect(delta.every(x => x === 0)).toBe(true);
    }
    expect(result.faults.filter(e => e.group !== "driver alone")).toEqual([]);
  }, 60000);
}
