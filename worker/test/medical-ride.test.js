import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { crashKind, loadModules, makeRig, measure } from "../../tools/crew_clip.mjs";
import { HURT } from "../../tools/medic_clip.mjs";

// A shaken driver is taken along in the doctor's car (medical-ride.js): door, a hand over his head, he sits down, and the camera rides with him.
const root = fileURLToPath(new URL("../../", import.meta.url)), PELVIS = 0;

async function ride(name, n, hurt, each) {
  const m = await loadModules(root), track = m.parseTrack(Uint8Array.from(readFileSync(new URL(`../../assets/tracks/${name}/track.bin`, import.meta.url))).buffer);
  const rig = makeRig(m, { track, layout: m.buildWorldLayout(track), seed: 5 }), kind = { ...crashKind(n * 2), pose: "on wheels", level: 2, hurt: HURT[hurt] ?? null, fire: false, worldFire: false, two: false, player: true };
  const camera = { position: new m.THREE.Vector3(), quaternion: new m.THREE.Quaternion(), up: new m.THREE.Vector3(0, 1, 0), fov: 35, near: 0.1, far: 900, aspect: 16 / 9, lookAt() {}, updateProjectionMatrix() {}, updateMatrixWorld() {} };
  const result = measure(rig, n, { kind, each: (t, dt) => each(rig.rd, t, dt, camera) });
  return { rig, result };
}
/** A place in the world, in the axes of the vehicle. */
const inside = (v, p) => { const dx = p[0] - v.x, dz = p[2] - v.z, c = Math.cos(v.yaw), s = Math.sin(v.yaw); return [dx * c - dz * s, p[1] - v.y, dx * s + dz * c]; };

describe("the doctor's car takes him along", () => {
  for (const [name, hurt] of [["gp", "bruised"], ["club", "dizzy"]]) it(`gets a ${hurt} driver in through an open door and drives off with him on ${name}`, async () => {
    const seen = { open: 0, through: 0, shutOn: 0, hand: 0, seated: 0, wander: 0, far: 0, driven: 0, shots: [], fast: 0 }; let first = null, start = null, before = null;
    const { rig, result } = await ride(name, 107, hurt, (rd, t, dt) => {
      const S = rd.medical, v = S.van; if (!S.live || !S.shot || !v) return;
      if (seen.shots.at(-1) !== S.shot.name) seen.shots.push(S.shot.name);
      const hips = inside(v, S.m.body.pelvis), W = v.spec.W / 2;
      if (S.shot.name === "into the medical car") {
        const u = v.doors[S.rideDoor], x = Math.abs(hips[0]); seen.open = Math.max(seen.open, u);
        if (x < W + 0.1 && x > W - 0.25) { seen.through++; if (u < 0.95) seen.shutOn++; } // on his way through the opening
        if (before !== null) seen.fast = Math.max(seen.fast, Math.hypot(hips[0] - before[0], hips[1] - before[1], hips[2] - before[2]) / dt); before = hips;
        const doc = S.people.find((p) => p.name0 === "doc"), h = S.m.body.pos[4]; if (doc && x < W + 0.2 && u > 0.9 && doc.hands.some((q) => q.on)) seen.hand++; void h;
      } else before = null;
      if (S.shot.name === "driven off" || S.shot.name === "to the medical centre") {
        seen.seated++; first ??= hips; start ??= [v.x, v.z];
        seen.wander = Math.max(seen.wander, Math.hypot(hips[0] - first[0], hips[1] - first[1], hips[2] - first[2])); seen.driven = Math.hypot(v.x - start[0], v.z - start[1]);
        expect(v.doors[S.rideDoor]).toBe(0);
      }
    });
    expect(seen.shots).toEqual(expect.arrayContaining(["into the medical car", "driven off", "to the medical centre"]));
    expect(seen.open).toBeGreaterThan(0.99); expect(seen.through).toBeGreaterThan(5); expect(seen.shutOn).toBe(0); // never through a door that is not open
    expect(seen.fast).toBeLessThan(2.2); // he sits down, he is not put there
    expect(seen.hand).toBeGreaterThan(20); // the doctor's hand is up while he goes in
    expect(seen.seated).toBeGreaterThan(200); expect(seen.wander).toBeLessThan(0.12); // he stays on his seat while it drives
    expect(seen.driven).toBeGreaterThan(40);
    expect(result.clear).toBeLessThan(260); expect(result.faults.filter((f) => f.group !== "driver alone")).toEqual([]);
    expect(rig.rd.medical.seatedIn ?? null).toBe(null); expect(rig.rd.vehicles.every((v) => v.state === 0)).toBe(true); // and afterwards nothing is left of it
    rig.rd.dispose(); void PELVIS;
  }, 120000);

  for (const name of ["gp", "club"]) it(`goes along with a driver who has only been fetched on ${name}`, async () => {
    let along = 0, near = 0, far = 0, cuts = 0, last = "", sat = false; const at = [NaN, NaN];
    const { rig } = await ride(name, 107, "none", (rd, t, dt, camera) => {
      const V = rd.medical.view2, sc = rd.scenes[0]; if (!sc.on || t < 6) return; V.camera(camera, dt, null); sat ||= sc.drv?.phase === "in the car";
      if (V.kind === "aboard" && V.on && V.taxi) { const v = V.taxi, d = Math.hypot(camera.position.x - v.x, camera.position.z - v.z); along += dt; near = Math.max(near, d); if (last !== "aboard") cuts++; else far = Math.max(far, Math.hypot(camera.position.x - at[0], camera.position.z - at[1]) / dt); at[0] = camera.position.x; at[1] = camera.position.z; }
      last = V.kind;
    });
    expect(sat).toBe(true); expect(cuts).toBe(1); expect(along).toBeGreaterThan(5); expect(along).toBeLessThan(8);
    expect(near).toBeLessThan(6.5); expect(far).toBeLessThan(25); rig.rd.dispose();
  }, 120000);
});
