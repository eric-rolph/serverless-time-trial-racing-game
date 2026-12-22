import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { parseTrack } from "../public/js/track.js";
import { buildAmbience } from "../public/js/ambience.js";
import { DestructionManager } from "../public/js/destruction.js";

// A replay that jumps, and the run one comes back to, show what is broken without breaking it once more.

const ctx = new Proxy({
  createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
  getImageData: (_x, _y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
  createLinearGradient: () => ({ addColorStop() {} }),
  createRadialGradient: () => ({ addColorStop() {} }),
  measureText: () => ({ width: 20 }),
  createPattern: () => ({}),
}, { get: (t, k) => (k in t ? t[k] : () => {}) });
beforeEach(() => vi.stubGlobal("document", { createElement: () => ({ width: 256, height: 256, getContext: () => ctx }) }));
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("things that broke earlier", () => {
  it("lie there at once, in silence, and are whole again after a restart", () => {
    const buf = readFileSync(new URL("../../assets/tracks/gp/track.bin", import.meta.url));
    const amb = buildAmbience(parseTrack(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)));
    const ud = amb.userData, dw = ud.destructibleWorld, m4 = new THREE.Matrix4();
    const up = (name) => { amb.getObjectByName(name).getMatrixAt(0, m4); return new THREE.Vector3().setFromMatrixColumn(m4, 1).normalize().y; };
    const lamp = () => amb.getObjectByName("Circuit floodlights").geometry.attributes.aLamp.getX(0);
    const landed = (ud.onSceneryLanded = vi.fn());
    const first = (tag) => ud.worldColliders.find((c) => c.tag === tag);
    ud.updateAmbience(10, 0, [0, -500, 0]);

    // From a replay: with the place and speed of the blow. From the running lap: with nothing but the id.
    for (const blow of [(c) => [c.pos, [28, 0, 6]], () => [null, null]]) {
      for (const [tag, name] of [["floodlight", "Circuit floodlight masts"], ["marshal_post", "Marshal posts"]]) {
        const c = first(tag);
        expect(dw.settleObject(c.id, ...blow(c)), tag).toBeTruthy();
        expect(up(name), tag).toBeLessThan(0.3);
      }
      expect(lamp()).toBe(0);
      expect(landed).not.toHaveBeenCalled();
      dw.resetDestructibles();
      expect(up("Circuit floodlight masts")).toBe(1);
      expect(lamp()).toBe(1);
    }

    // What the camps draw remembers that it has to be mended
    const camp = [...ud.movables].filter(([id]) => /^(camp|fan)/.test(ud.worldColliders[id - 1].owner ?? "")).slice(0, 40);
    expect(camp.length).toBeGreaterThan(5);
    const mended = camp.map(([, m]) => vi.spyOn(m, "restore"));
    const broke = camp.map(([id]) => dw.settleObject(id, null, null) !== null);
    expect(broke.some(Boolean)).toBe(true);
    dw.resetDestructibles();
    camp.forEach(([id, m], i) => { if (broke[i]) expect(mended[i], `${m.tag} ${id}`).toHaveBeenCalledTimes(1); });

    // Their canopies and tables are drawn from a texture: it changes while something moves, and not after a settled break
    const setter = Object.getOwnPropertyDescriptor(THREE.Texture.prototype, "needsUpdate").set;
    let drawn = 0;
    const watch = vi.spyOn(THREE.Texture.prototype, "needsUpdate", "set").mockImplementation(function (v) { if (this.isDataTexture) drawn++; setter.call(this, v); });
    let clock = 20;
    const frames = (sec) => { const was = drawn; for (const end = clock + sec; clock < end;) ud.updateAmbience((clock += 1 / 60), 0, [0, -500, 0]); return drawn - was; };
    const tent = camp.find(([, m], i) => broke[i] && /gazebo|awning|tent|umbrella/.test(m.tag))[0];
    frames(0.1);
    dw.breakObject(tent, null, null);
    expect(frames(1)).toBeGreaterThan(20);
    dw.resetDestructibles();
    frames(0.1);
    dw.settleObject(tent, null, null);
    frames(0.05);
    expect(frames(2)).toBe(0);
    dw.resetDestructibles();
    frames(0.1);
    ud.breakageRate = 0; // seen live in a paused replay
    dw.breakObject(tent, null, null);
    const stopped = frames(0.5);
    ud.breakageRate = 1;
    expect(frames(1)).toBeGreaterThan(20);
    expect(stopped).toBeLessThan(35);
    dw.resetDestructibles();
    watch.mockRestore();

    // A blow seen live falls with the time of the replay: a paused one stands still
    const mast = first("floodlight");
    expect(dw.breakObject(mast.id, mast.pos, [28, 0, 6])?.type).toBe("floodlight");
    ud.breakageRate = 0;
    for (let t = 50; t < 53; t += 1 / 60) ud.updateAmbience(t, 0, [0, -500, 0]);
    expect(up("Circuit floodlight masts")).toBe(1);
    ud.breakageRate = 1;
    for (let t = 53; t < 56; t += 1 / 60) ud.updateAmbience(t, 0, [0, -500, 0]);
    expect(up("Circuit floodlight masts")).toBeLessThan(0.3);
    expect(landed).toHaveBeenCalledTimes(1);
  }, 60000);

  it("are missing from the car without flying off it again", () => {
    const scene = new THREE.Scene(), car = new THREE.Group(), wheels = [0, 1, 2, 3].map(() => new THREE.Mesh());
    const wing = new THREE.Mesh();
    car.userData = { detachableParts: { front_wing_L: { group: wing, pivot: new THREE.Vector3() } }, setWheelDetached: vi.fn(), setMirrorBroken: vi.fn() };
    car.add(wing);
    scene.add(car);
    const effects = { emitPartDetachBurst: vi.fn(), emitMaterialImpact: vi.fn(), emitTireBlowout: vi.fn() }, crumple = { detachPart: vi.fn() };
    const dm = new DestructionManager(scene, car, wheels, { userData: { sampleGroundHeight: () => 0, worldColliders: [] } }, null, effects);
    const moving = () => [...dm._carParts.map((s) => s.body), ...dm._detachedWheels.map((w) => w.body), ...dm._allPools.flatMap((p) => p.items)].filter((b) => b.active).length;

    dm.settleCarParts((1 << 2) | (1 << 10), crumple); // the nose takes both halves of the wing with it
    expect(crumple.detachPart.mock.calls.flat()).toEqual(expect.arrayContaining(["front_wing_L", "front_wing_R", "nose_cone"]));
    expect(wheels.map((w) => w.visible)).toEqual([false, true, true, true]);
    expect(car.userData.setWheelDetached).toHaveBeenCalledWith(0, true);
    const blown = () => effects.emitPartDetachBurst.mock.calls.length + effects.emitMaterialImpact.mock.calls.length;
    expect(moving()).toBe(0);
    // The run goes on: the same parts are known to be gone, a further one comes off as always
    dm.syncCarParts((1 << 2) | (1 << 10), [0, 0, 0], [0, 0, 0, 1], [0, 0, 20], [0, 0, 0], wheels, crumple);
    expect(moving() + blown()).toBe(0);
    dm.syncCarParts((1 << 2) | (1 << 10) | (1 << 11), [0, 0, 0], [0, 0, 0, 1], [0, 0, 20], [0, 0, 0], wheels, crumple);
    expect(dm._detachedWheels.map((w) => w.body.active)).toEqual([false, true, false, false]);
    dm.reset();
    expect(wheels.every((w) => w.visible)).toBe(true);
    expect(wing.visible).toBe(true);
  });
});
