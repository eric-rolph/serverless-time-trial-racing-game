import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Gait } from "../public/js/gait.js";
import * as F from "../public/js/crew-figures.js";
import { loadModules, makeRig, measure } from "../../tools/crew_clip.mjs";
import { depthInVehicle } from "../../tools/crew_solid.mjs";
import { Feet, soles } from "../../tools/gait_check.mjs";

// Forward kinematics of an ankle before the boot is turned.
// The step and free ankle move with the cab, the support foot stays on the road.
function ankle(s, h, pitch, bend, spread) {
  const down = .40 * Math.cos(pitch) + .36 * Math.cos(pitch - bend);
  return [s * Math.sin(spread) * down, h - s * (.05 + Math.cos(spread) * down),
    s * (.40 * Math.sin(pitch) + .36 * Math.sin(pitch - bend))];
}

describe("standing on one boot at a high door", () => {
  // GP 3. The other shoe is in the cab. As the knee folds, the ankle
  // reaches its flexion limit and the heel has to roll off the road.
  it.each([[0, .11, .50], [1, .11, .50], [0, -.12, .33], [1, -.12, .33]])("keeps the toe of boot %i down on a %f grade while the hip lowers", (side, grade, step) => {
    const g = new Gait(), fr = new Float64Array(108), fin = new Float64Array(20);
    const actor = { fr, fin, tread: g }, p = new Float64Array(24);
    const sign = side ? -1 : 1, o = 12 * side, road = { under: (_, z) => grade * (z + .16) };
    for (const k of [0, 12, 96]) fr[k] = fr[k + 4] = fr[k + 8] = 1;
    g.held = g.free = true;
    g.contacts.set([sign * .20, 0, -.16, 0, 1], 5 * side);
    g.contacts.set([-sign * .15, step, .29, 0, .93925], 5 * (1 - side));
    let start, onToe = 0;
    for (let frame = 0; frame <= 30; frame++) {
      const h = .80 - .14 * frame / 30;
      g.clock(0, 0, 0, 1, 1 / 60);
      g.home(fin, 11, 12, 13, 14, 17, 15);
      g.solve(0, h, road);
      fr[22] = fr[106] = h;
      g.doorSupport(fr, 12);
      g.legs(fr, 12, fin, 11, 12, 13, 14, 17);
      soles(F, actor, p);
      const height = j => p[j + 1] - road.under(p[j], p[j + 2]);
      expect(g.leg[6 * side + 4]).toBeGreaterThanOrEqual(-.62);
      expect(Math.abs(Math.min(height(o), height(o + 3), height(o + 6), height(o + 9)))).toBeLessThan(.01);
      if (height(o) > .05) {
        start ??= p.slice(o + 9, o + 12);
        expect(Math.abs(height(o + 9))).toBeLessThan(.01);
        expect(Math.hypot(p[o + 9] - start[0], p[o + 11] - start[2])).toBeLessThan(.003);
        onToe++;
      }
    }
    expect(onToe).toBeGreaterThan(10);
  });

  it.each([0, 1])("keeps boot %i loaded without lowering the other ankle", side => {
    for (const s of [.7, 1, 1.13]) {
      const g = new Gait();
      const pose = [1.4, 1.8, 1.4, 1.8, .12];
      const h = .985 * s, fr = [s, 0, 0, 0, s, 0, 0, 0, s, 0, h, 0];
      g.clock(0, 0, 0, s, 1 / 60);
      g.held = true;
      g.contacts[5 * side + 4] = 1;
      g.X[side] = (side === 0 ? .09 : -.09) * s;
      g.doorSupport(fr, 0);
      const before = ankle(s, h, ...pose.slice(2));
      expect(g.doorDrop).toBeGreaterThan(.04);
      expect(g.doorDrop).toBeLessThan(.12);
      g.legs(fr, 0, pose, 0, 1, 2, 3, 4);
      const q = (1 - side) * 6;
      const after = ankle(s, fr[10], g.leg[q + 2], g.leg[q + 3], g.leg[q + 1]);
      expect(Math.hypot(...after.map((v, i) => v - before[i]))).toBeLessThan(1e-6);
      g.contacts.fill(0);
      g.doorSupport(fr, 0);
      expect(g.doorDrop).toBe(0);
      expect(pose).toEqual([1.4, 1.8, 1.4, 1.8, .12]);
    }
  });

  // These two road slopes used to leave neither foot on the ground
  // for over 400 ms. An early correction drove the other shin into the truck.
  it.each([["club", 5, 78, 18], ["gp", 6, 107, 2]])("steps over the sill on %s", async (name, seed, n, job) => {
    const m = await loadModules();
    const file = new URL(`../../assets/tracks/${name}/track.bin`, import.meta.url);
    const track = m.parseTrack(Uint8Array.from(readFileSync(file)).buffer);
    const rig = makeRig(m, { track, seed, layout: m.buildWorldLayout(track) });
    const { cl, rd } = rig, feet = new Feet();
    const ground = (x, z) => rd.ground(x, z);
    let count = 0, worst = 0, floating = 0, length = 0, clipping = 0, obstruction = 0;
    measure(rig, n, { seconds: 25, every: 99, each(_t, dt) {
      const c = rd.crew.find(p => p.job === job && p.h > 255 && (p.phase === 2 || p.phase === 5));
      if (!c?.veh) return;
      const a = cl._actors[c.h & 255];
      if (!a?.active || a.gen !== c.h >>> 8 || a.zeroed || !a.posed || !a.shown || !a.tread.held) return;
      const w = a.tread.contacts;
      feet.look(F, a, ground, dt, () => {});
      const held = Math.max(w[4], w[9]) >= .95;
      if (held) {
        count++;
        worst = Math.max(worst, feet.high);
      }
      floating = held && feet.high > .02 ? floating + dt : 0;
      length = Math.max(length, floating);
      clipping = depthInVehicle(m.models, cl, a, c.veh).deep > .055 ? clipping + dt : 0;
      obstruction = Math.max(obstruction, clipping);
    } });
    expect(count).toBeGreaterThan(40);
    expect(worst).toBeLessThan(.032);
    expect(length).toBeLessThan(.05);
    expect(obstruction).toBeLessThan(.05);
  }, 60_000);
});
