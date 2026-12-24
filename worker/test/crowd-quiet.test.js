import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { parseTrack } from "../public/js/track.js";
import { buildWorldLayout } from "../public/js/world-colliders.js";
import { CrowdLife } from "../public/js/crowd-life.js";
import { STATE } from "../public/js/injury.js";
import { createNearPeople } from "../public/js/people-near.js";

// When somebody is badly hurt the stands fall silent from the place outward, and nobody floats above the ground.

vi.setConfig({ testTimeout: 60_000 });
const DT = 1 / 60;
let track, layout;
beforeAll(() => {
  track = parseTrack(Uint8Array.from(readFileSync(new URL("../../assets/tracks/gp/track.bin", import.meta.url))).buffer);
  layout = buildWorldLayout(track);
}, 60_000);

function rig() {
  const heard = {}, ambience = { userData: { layout, sampleGroundHeight: layout.sampleGroundHeight, setCrowdReaction(r) { Object.assign(heard, r, { at: r.mournPos && { x: r.mournPos.x, z: r.mournPos.z } }); } } };
  const cl = new CrowdLife({ scene: new THREE.Scene(), ambience, THREE, seed: 5, track, layout, effects: { emitExtinguisherSpray() {}, suppressWorldFire() { return 0; } } });
  cl._dirTimer = cl._pitCd = 1e9;
  const ctx = { carPos: new THREE.Vector3(1e4, 0, 1e4), carSpeed: 0, camPos: new THREE.Vector3(), camFwd: new THREE.Vector3(0, 0, 1), caution: false, flagMode: 0, paused: false, rivals: null, tick: 0 };
  return { cl, ctx, heard, run(sec) { for (let i = 0; i < Math.round(sec / DT); i++) { ctx.tick += 7; cl.update(DT, ctx); } } };
}

describe("silence after a bad accident", () => {
  it("reaches the stands with its place when somebody in the crowd is hurt", () => {
    const R = rig();
    R.cl._somebodyHurt(120, 3, -45, true);
    R.run(3);
    expect(R.heard.mourn).toBeCloseTo(1, 1);
    expect(R.heard.mournRadius).toBeGreaterThan(80);
    expect(R.heard.at).toEqual({ x: 120, z: -45 });
  });

  it("does the same for a driver, once, and ends when that is over or the race starts again", () => {
    const R = rig();
    for (let i = 0; i < 180; i++) { R.cl.keepQuiet(true, 60 + i, 20); R.run(DT); } // the wreck still slides: the place stays
    expect(R.heard.at).toEqual({ x: 60, z: 20 });
    expect(R.heard.mourn).toBeCloseTo(1, 1);
    expect(R.cl._solemnAt(-900, 900)).toBe(true); // nobody cheers, wherever he is
    R.cl.keepQuiet(false); R.run(5);
    expect(R.heard.mourn).toBeCloseTo(0, 2);
    expect(R.cl._solemnAt(-900, 900)).toBe(false);
    R.cl.keepQuiet(true, 0, 0); R.run(2); R.cl.reset();
    R.run(DT);
    expect(R.heard.mourn).toBeLessThan(0.05);
  });

  it("does not start again from the wreck when somebody in the crowd turns out to be hurt as well", () => {
    const R = rig();
    R.cl.keepQuiet(true, 10, 10); R.run(4);
    const before = R.heard.mournRadius;
    R.cl._somebodyHurt(20, 3, 12, false); R.run(0.5);
    expect(R.heard.mournRadius).toBeGreaterThan(before);
  });
});

describe("shade on the ground", () => {
  it("lies below a body from the head to the feet, darker than at the feet of somebody standing", () => {
    const near = createNearPeople({ atmosphere: null, crowdVertex: "void crowdVertex(out vec3 a, out vec3 b) { a = b = vec3(0.0); }", uniforms: { uCrowdWet: { value: 0 }, uCrowdNight: { value: 0 } }, pool: { array: new Float32Array(20), count: 0 }, REC: 20 });
    const shade = near.root.getObjectByName("Shade below people");
    const body = (x, y, z, headY, reach) => { const f = new Float64Array(72); f[9] = x; f[10] = 0.05; f[11] = z; f[21] = x + reach / 2; f[22] = y; f[23] = z; f[45] = x + reach; f[46] = headY; f[47] = z; f[40] = 1; return { active: true, shown: true, posed: true, onScreen: true, act: 0, scale: 1, yaw: 0, mi: -1, x, y: 0, z, fr: f }; };
    near.adopt({ _actors: [body(2, 0.12, 0, 0.0, 1.5), body(6, 0.9, 0, 1.5, 0)], _bodyArr: [], _bodyMult: [] });
    expect(shade.count).toBe(2);
    const m = shade.instanceMatrix.array, dark = shade.geometry.getAttribute("aDark").array;
    expect(m[12]).toBeCloseTo(2.75, 2); // half way between the feet and the head
    expect(Math.hypot(m[8], m[10])).toBeGreaterThan(0.95);
    expect(Math.hypot(m[24], m[26])).toBeLessThan(0.3);
    expect(dark[0]).toBeGreaterThan(dark[1] * 1.8);
    // on a slope the shade lies on the slope, on a platform it stays level
    near.adopt({ _actors: [body(2, 0.12, 5, 0.0, 1.5), body(20, 0.12, 5, 0.0, 1.5)], _bodyArr: [], _bodyMult: [], _ground: (x) => (x < 10 ? (x - 2) * 0.3 : -3) });
    expect(m[9] / m[8]).toBeCloseTo(0.3, 3);
    expect(m[13]).toBeCloseTo(0.02 + 0.75 * 0.3, 2);
    expect(m[25]).toBe(0);
  });
});
