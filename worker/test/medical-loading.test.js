import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { crashKind, loadModules, makeRig, measure } from "../../tools/crew_clip.mjs";
import { HURT } from "../../tools/medic_clip.mjs";
import { bones, standing } from "../public/js/crew-figures.js";
import { Person } from "../public/js/medical-people.js";
import { vehicleGeometry } from "../public/js/rescue-models.js";

const root = fileURLToPath(new URL("../../", import.meta.url));

async function loadRescue(name, fps, seconds, each) {
  const m = await loadModules(root);
  const track = m.parseTrack(Uint8Array.from(readFileSync(new URL(
    "../../assets/tracks/" + name + "/track.bin", import.meta.url))).buffer);
  const rig = makeRig(m, { track, layout: m.buildWorldLayout(track), seed: 5 });
  const kind = { ...crashKind(6), pose: "against a rail", level: 2, hurt: HURT.trapped,
    fire: false, worldFire: false, two: false, player: true, fps };
  measure(rig, 115, { kind, seconds, each(time, dt) {
    const s = rig.rd.medical;
    if (s.live && s.shot) each(s, time, dt);
  } });
}

// Measure rotation of the drawn sleeve, including its roll, even when
// the elbow and the grip both barely move.
function turn(a, b, joint) {
  let dot = 0;
  for (let k = joint * 12; k < joint * 12 + 9; k += 3) {
    const len = v => Math.hypot(v[k], v[k + 1], v[k + 2]);
    dot += (a[k] * b[k] + a[k + 1] * b[k + 1] + a[k + 2] * b[k + 2]) / (len(a) * len(b));
  }
  return Math.acos(Math.max(-1, Math.min(1, (dot - 1) / 2)));
}

for (const [name, fps] of [["gp", 60], ["club", 30]]) {
  it(`keeps the crew's arms steady through the lift and both pushers behind their grips on ${name} at ${fps} fps`, async () => {
    const f = new Float64Array(standing().length), held = [0, 0], released = [0, 0], last = new Map();
    let miss = 0, elbow = 0, upper = 0, fore = 0, behind = Infinity, samples = 0;
    let clearance = Infinity;
    await loadRescue(name, fps, 67, (s, time, dt) => {
      for (const p of s.people) {
        const a = p.actor;
        if (!p.used || !p.shown || !a?.active || !a.posed || !a.inView || a.zeroed) continue;
        f.set(a.fr.subarray(12, 24));
        bones(f, a.fin, a.leftHand, a.rightHand, null, null, null, a.tread.leg, a.fr, 96, a.tracking || !!(a.fixation && a.balance));
        // A new shot, a reused actor or a hidden frame starts a fresh comparison.
        const prev = last.get(a) ?? { f: new Float64Array(f.length) };
        if (prev.shot === s.shot && prev.seed === a.seed && time - prev.time < dt * 1.1) {
          upper = Math.max(upper, turn(prev.f, f, 6) / dt, turn(prev.f, f, 19) / dt);
          fore = Math.max(fore, turn(prev.f, f, 8) / dt, turn(prev.f, f, 21) / dt);
          samples++;
        }
        prev.f.set(f); prev.shot = s.shot; prev.time = time; prev.seed = a.seed;
        last.set(a, prev);
        if (s.shot.name === "his legs are stuck" && p.name0 === "m1") {
          // Measure from the centre of this rescuer's own helmet. On the
          // reach over the halo the elbow used to pass right through it.
          const head = 4 * 12;
          for (const joint of [8, 21]) {
            const d = [0, 1, 2].map(j => f[joint * 12 + 9 + j] - f[head + 9 + j] - 0.19 * f[head + 3 + j]);
            clearance = Math.min(clearance, Math.hypot(...d) / a.scale);
          }
        }
        if (s.shot.name !== "loaded") continue;
        const i = p.name0 === "m1" ? 1 : p.name0 === "m2" ? 0 : -1;
        if (i < 0) continue;
        const side = s.at.side < 0 ? 1 - i : i, b = side ? 18 : 5;
        const h = p.hands[i];
        if (!h.on && !a.brace) released[i] += dt;
        if (!h.on || h.t < 1) continue;
        held[i] += dt;
        elbow = Math.max(elbow, a.fin[side ? 10 : 7]);
        // The grip lies 55 mm along the palm from the wrist.
        const w = (b + 4) * 12, palm = s.local([0, 1, 2].map(j => f[w + 9 + j] - 0.055 * f[w + 3 + j]));
        miss = Math.max(miss, Math.hypot(palm[0] - h.at[0], palm[1] - h.at[1], palm[2] - h.at[2]));
        const shoulder = s.local(f.subarray(b * 12 + 9, b * 12 + 12));
        behind = Math.min(behind, h.at[2] - shoulder[2]);
      }
    });
    expect(Math.min(...held)).toBeGreaterThan(4.7);
    expect(Math.min(...released)).toBeGreaterThan(3.7);
    expect(behind).toBeGreaterThan(0);
    expect(clearance).toBeLessThan(Infinity);
    expect(clearance).toBeGreaterThan(0.17);
    expect(miss).toBeLessThan(0.045);
    expect(elbow).toBeLessThan(2.65);
    expect(samples).toBeGreaterThan(fps * 180);
    expect(upper).toBeLessThan(20);
    expect(fore).toBeLessThan(24);
  }, 60000);
}

it("releases the grip pose if the rescue is reset in the middle of the push", async () => {
  const held = new Set();
  // measure resets the director immediately after the requested duration.
  await loadRescue("gp", 24, 59, s => {
    if (s.shot.name !== "loaded") return;
    for (const p of s.people) if (p.used && p.actor?.brace) held.add(p.actor);
  });
  expect(held.size).toBe(2);
  for (const a of held) expect(a.brace).toBe(false);
}, 60000);

it("allows equivalent shoulder angles at a sideways reach and a fresh grip after a cut", () => {
  const p = new Person(0);
  p.dt = 1 / 60;
  p.P.set([0.4, Math.PI / 2, 0.2], 5);
  p.P[18] = 0.1;
  p.write(p.out, true);
  // Rotation about the raised arm offsets this change of shoulder angle.
  p.P[5] += 2;
  p.P[18] += 2;
  p.write(p.out, true);
  expect(p.out[19]).toBeCloseTo(2.1);
  p.P[18] = -0.9;
  p.write(p.out, true);
  expect(p.out[19]).toBeCloseTo(2.1 - 10 / 60);
  p.anew = true;
  p.P[18] = -0.9;
  p.write(p.out, true);
  expect(p.out[19]).toBeCloseTo(-0.9);
});

it("keeps the ambulance's loading table clear for the stretcher that is pushed in", () => {
  const p = vehicleGeometry("ambulance").attributes.position.array;
  // Where the stretcher stands in the end (medical-scenes.js, load): 0.20 m left of the middle, its mattress at 1.245 m,
  // the feet of the folded frame 0.29 m below it, grips and handles included.
  let inside = 0, deck = 0;
  for (let i = 0; i < p.length; i += 3) {
    const x = Math.abs(p[i] + 0.20), y = p[i + 1], z = p[i + 2];
    if (x < 0.310 && z > -2.84 && z < -0.42 && y > 0.957 && y < 1.70) inside++;
    if (x < 0.345 && z > -2.80 && z < -0.40 && y > 0.93 && y < 0.957) deck++;
  }
  expect(inside).toBe(0);
  expect(deck).toBeGreaterThan(3);
});
