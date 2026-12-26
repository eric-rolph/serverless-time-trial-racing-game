import { beforeAll, describe, expect, it } from "vitest";
import { HURT } from "../../tools/medic_clip.mjs";
import { crashKind, loadModules, measure } from "../../tools/crew_clip.mjs";
import { grip, rigFor } from "../../tools/rollover-grip.mjs";

describe("turning a car back onto its wheels", () => {
  let m;
  beforeAll(async () => { m = await loadModules(); }, 60_000);

  // Exercise both ways of tipping. The last two cases used to show a hand
  // moving much faster than the solved wrist as the elbow straightened.
  it.each([
    ["gp", 5, 114, "roof", "arm2", 30],
    ["club", 6, 127, "roof", "leg1", 30],
    ["club", 6, 113, "side", "bruised", 60],
    ["club", 53, 165, "side", "arm2", 60],
    ["gp", 97, 219, "side", "trapped", 60],
    ["gp", 52, 155, "roof", "bruised", 60],
    ["club", 53, 168, "roof", "arm2", 60],
  ])("%s rig %i case %i keeps the crew clear and in reach of the %s", (circuit, seed, n, pose, hurt, fps) => {
    const r = grip(m, rigFor(m, circuit, seed), { n, pose, hurt, fps });
    expect(r.faults).toEqual([]);
    // Four visible people, both hands, from the initial grip through release.
    expect(r.count).toBeGreaterThan(7.7 * fps * 8);
    expect(r.pressing).toBeGreaterThan(5.1 * fps * 8);
    expect(r.close / r.pressing).toBeGreaterThan(pose === "roof" ? 0.5 : 0.2);
    expect(r.deep / r.count).toBeLessThan(0.006);
    expect(r.peak).toBeLessThan(7);
    expect(r.fast / r.count).toBeLessThan(0.01);
  }, 90_000);

  it("leaves shoulder room at the medical audit's 15 Hz sample interval", () => {
    const kind = { ...crashKind(226), pose: "on its side", level: 2, hurt: HURT.bruised,
      fire: false, worldFire: false, two: false, player: true, fps: 60 };
    const rig = rigFor(m, "club", 6);
    let frames = 0;
    const r = measure(rig, 113, { kind, seconds: 24, every: 1 / 15, each() {
      if (rig.rd.medical.shot?.name === "they turn it over") frames++;
    }});
    expect(frames).toBeGreaterThan(450);
    expect(r.faults).toEqual([]);
  }, 90_000);
});
