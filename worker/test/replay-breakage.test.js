import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { parseTrack } from "../public/js/track.js";
import { buildAmbience } from "../public/js/ambience.js";
import { DestructionManager } from "../public/js/destruction.js";
import { WorldLog } from "../public/js/replay.js";
import { PART_FLAG } from "../public/js/sim.js";
import { TestDriver } from "../../tools/car_table.mjs";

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

// Exercise the app's real part-event handler with a saved world log. Keep
// the contact's separate sound and debris events out of the seat fixture.
function replayParts(dm, wheels, crumple, state) {
  const app = readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
  const dispatch = app.match(/function showReplayHit\([^]*?\n\}/)[0];
  const bindings = {
    destruction: dm, wheelMeshes: wheels, crumple, SHELL_Y: 0,
    _replayHit: WorldLog.blankHit(), _replayState: {}, _impCarQuat: new THREE.Quaternion(),
    _impCarPos: new THREE.Vector3(), _impLinVel: new THREE.Vector3(), _impAngVel: new THREE.Vector3(),
    _impAudioCb: null, camera: null, notifyDetachedWheels: vi.fn(), tape: { stateAt: () => state },
  };
  return new Function(...Object.keys(bindings),
    "let _replayParts = 0;\n" + dispatch + "\nreturn (log, i, quiet) => showReplayHit(log, i, tape, quiet);")(...Object.values(bindings));
}

describe("a pit repair in replay", () => {
  const kernel = new WebAssembly.Module(readFileSync(new URL("../../assets/practice/ar01.wasm", import.meta.url)));
  const cases = [
    ["nose", false, 0, 2, 16.5, PART_FLAG.NOSE_CONE],
    ["rear wing", true, 0, -2, 13, PART_FLAG.REAR_WING],
    ["right wing and wheel", false, -.74, 1.8, 24, PART_FLAG.WHEEL_FR],
  ];
  const runs = cases.flatMap(row => [false, true].map(quiet => [quiet ? "seeking" : "playing", ...row, quiet]));
  it.each(runs)("%s restores the %s after service", async (_mode, _part, wet, x, z, speed, bit, quiet) => {
    const driver = await TestDriver.create(kernel, { wet }), { sim } = driver;
    expect(driver.reach(45)).toBe(true);
    const state = sim.state(), [px, py, pz] = state.pos;
    sim.applyCarContact(px + x, py, pz + z, 0, 0, -Math.sign(z), speed, speed * 400, 1);
    const mask = sim.partFlags();
    expect(mask & bit).toBe(bit);
    const log = new WorldLog(), parts = { partFlags: () => sim.partFlags() };
    log.capture(parts, 4, true);
    sim.pitRepair();
    log.capture(parts, 8, true);
    log.capture({ partFlags: () => mask }, 12, true);
    // A synthetic mixed snapshot. Keep the wheel off and shed the rear
    // wing in the same sample that restores the front assembly.
    if (mask & PART_FLAG.WHEEL_FR) log.capture({ partFlags: () => PART_FLAG.WHEEL_FR | PART_FLAG.REAR_WING }, 16, true);
    const saved = new WorldLog(log.saved);
    expect([4, 8, 12, 8].map(t => saved.partFlagsAt(t))).toEqual([mask, 0, mask, 0]);

    const car = new THREE.Group(), scene = new THREE.Scene(), wheels = Array.from({ length: 4 }, () => new THREE.Mesh());
    const attached = {};
    for (const part of ["nose_cone", "front_wing_L", "front_wing_R", "rear_wing"]) {
      const group = new THREE.Group();
      car.add(group);
      attached[part] = { group, pivot: new THREE.Vector3() };
    }
    car.userData = { detachableParts: attached, setMirrorBroken: vi.fn(), setWheelDetached: vi.fn() };
    scene.add(car);
    const effects = { emitPartDetachBurst: vi.fn() }, crumple = { reset: vi.fn(), detachPart: vi.fn() };
    const dm = new DestructionManager(scene, car, wheels, { userData: { sampleGroundHeight: () => 0, worldColliders: [] } }, null, effects);
    const visible = () => Object.values(attached).every(({ group }) => group.visible && group.parent === car);
    const resetWorld = vi.spyOn(dm, "reset");
    const show = replayParts(dm, wheels, crumple, state);
    show(saved, 0, quiet);
    expect(visible()).toBe(false);
    expect(wheels[0].visible).toBe(!(mask & PART_FLAG.WHEEL_FR));
    const bursts = effects.emitPartDetachBurst.mock.calls.length;
    expect(bursts > 0).toBe(!quiet);
    show(saved, 1, quiet);
    expect(visible()).toBe(true);
    expect(wheels.every(w => w.visible)).toBe(true);
    expect(crumple.reset).toHaveBeenCalledOnce();
    expect(resetWorld).not.toHaveBeenCalled();
    expect(effects.emitPartDetachBurst).toHaveBeenCalledTimes(bursts);
    show(saved, 2, quiet);
    expect(visible()).toBe(false);
    expect(effects.emitPartDetachBurst).toHaveBeenCalledTimes(2 * bursts);
    if (mask & PART_FLAG.WHEEL_FR) {
      show(saved, 3, quiet);
      expect(wheels[0].visible).toBe(false);
      expect(attached.front_wing_R.group.parent).toBe(car);
      expect(attached.front_wing_R.group.visible).toBe(true);
      expect(dm._detachedMask).toBe(PART_FLAG.WHEEL_FR | PART_FLAG.REAR_WING);
      expect(effects.emitPartDetachBurst).toHaveBeenCalledTimes(quiet ? 0 : 2 * bursts + 1);
    }
  });
});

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
