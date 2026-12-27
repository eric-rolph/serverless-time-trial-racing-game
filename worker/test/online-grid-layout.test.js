import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { installGridPaint } from "../public/js/track.js";
import { parseTrackBytes } from "../public/js/world-colliders.js";
import { OnlineWorld } from "../public/js/online-world.js";

const vec = p => new THREE.Vector3(...p);
const load = name => parseTrackBytes(readFileSync(new URL("../../assets/tracks/" + name + "/track.bin", import.meta.url)));

// Record the actual arguments handed to sim_set_grid_pose, without loading a
// physics engine, launching a game or rendering anything.
function seat() {
  return {
    e: { sim_set_grid_pose: true, sim_apply_car_contact: true },
    setCompound() {}, setWear() {}, setSetup() {},
    setGridPose(x, y, z, yaw) { this.pos = [x, y, z]; this.yaw = yaw; },
    state() { return { pos: this.pos, quat: [0, 0, 0, 1], wheels: [] }; },
  };
}

function paint(track) {
  const group = new THREE.Group(), line = new THREE.Object3D();
  line.position.fromArray(track.center[0]);
  installGridPaint(group, track, line, new THREE.MeshBasicMaterial());
  return { group, line, batch: group.children[0], set: group.userData.setOnlineGrid };
}

describe("online grid paint", () => {
  it.each(["club", "gp", "rot-916936", "rot-916937"])("matches both online starts on %s and restores the offline grid", name => {
    const track = load(name), { group, line, batch, set } = paint(track);
    const original = batch.instanceMatrix.array.slice(), checker = line.position.clone();
    const lanes = batch.geometry.attributes.aGridLane, offline = lanes.array.slice();
    expect(lanes.isInstancedBufferAttribute).toBe(true);
    const matrix = new THREE.Matrix4();
    const yaw = new DataView(track.tris.buffer, track.tris.byteOffset + track.tris.byteLength + 4, 4).getFloat32(0, true);
    expect(batch.count).toBe(8);
    for (const count of [2, 4, 2]) {
      const world = new OnlineWorld(Array.from({ length: count }, seat), track);
      set(count);
      expect(group.children).toEqual([batch]);
      expect(batch.count).toBe(count);
      expect(line.position.clone().addScaledVector(vec(track.tangent[0]).normalize(), 1.025).distanceTo(checker)).toBeLessThan(.001);
      for (let i = 0; i < count; ++i) {
        // Lock the previous seat positions independently of the shared helper.
        const s = track.spawnIndex + (count === 4 && i < 2 ? 4 : 0);
        const lane = count === 2 ? Math.min(2.3, track.width[s] * .23)
          : i < 2 ? Math.min(3.5, track.width[s] / 2 - 1.3) : 1.16;
        const lat = lane * (i % 2 ? 1 : -1);
        expect(lanes.getX(i)).toBeCloseTo(lat, 5);
        expect(lanes.getY(i)).toBeCloseTo(2 / track.width[s], 6);
        const up = vec(track.up[s]), tangent = vec(track.tangent[s]);
        const side = new THREE.Vector3().crossVectors(up, tangent).normalize();
        const expected = vec(track.center[s]).addScaledVector(up, .9).addScaledVector(side, lat);
        const car = vec(world.sims[i].pos);
        expect(car.distanceTo(expected)).toBeLessThan(1e-9);
        expect(world.sims[i].yaw).toBe(yaw);
        batch.getMatrixAt(i, matrix);
        const mark = new THREE.Vector3().setFromMatrixPosition(matrix);
        const error = mark.clone().sub(car).projectOnPlane(up);
        expect(error.length()).toBeLessThan(.001);
        expect(batch.boundingSphere.containsPoint(mark)).toBe(true);
        expect(new THREE.Vector3(0, 0, 1).transformDirection(matrix).dot(tangent.normalize())).toBeGreaterThan(.99999);
      }
      const version = batch.instanceMatrix.version;
      set(count);
      expect(batch.instanceMatrix.version).toBe(version);
    }
    set(0);
    expect(batch.count).toBe(8);
    expect(batch.instanceMatrix.array).toEqual(original);
    expect(lanes.array).toEqual(offline);
    expect(line.position).toEqual(checker);
  });

  it.each(["club", "gp", "rot-916936", "rot-916937"])("staggers 6- and 8-car online grids cleanly on %s", name => {
    const track = load(name), { batch, set } = paint(track);
    for (const count of [6, 8]) {
      const world = new OnlineWorld(Array.from({ length: count }, seat), track, 7);
      set(count);
      expect(batch.count).toBe(count);
      // Every pair of cars must start with clear physical separation (no overlap on launch).
      for (let i = 0; i < count; ++i) {
        for (let j = i + 1; j < count; ++j) {
          const dist = vec(world.sims[i].pos).distanceTo(vec(world.sims[j].pos));
          expect(dist).toBeGreaterThan(4.5);
        }
      }
    }
    set(0);
    expect(batch.count).toBe(8);
  });

  it("rejects invalid grids without corrupting the previous paint", () => {
    const track = load("club"), { batch, set } = paint(track);
    set(2);
    const original = batch.instanceMatrix.array.slice();
    expect(() => set(1)).toThrow(/grid/);
    expect(() => set(9)).toThrow(/grid/);
    track.checkpoints[0] = track.spawnIndex + 4;
    expect(() => set(4)).toThrow(/grid/);
    expect(() => new OnlineWorld(Array.from({length: 4}, seat), track)).toThrow(/grid/);
    expect(batch.count).toBe(2);
    expect(batch.instanceMatrix.array).toEqual(original);
  });
});
