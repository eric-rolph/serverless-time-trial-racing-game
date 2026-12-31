// A version 3 circuit with a surface map, from the generator's bytes through the game to the referee
// (docs/DRIVING-NEXT.md section 14, package 1; docs/CONTRACTS.md section 8).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { guideLap } from "../public/js/guide-lap.js";
import { MATERIALS } from "../public/js/materials.js";
import { Sim, STATUS } from "../public/js/sim.js";
import { FEATURE, KERB_KINDS, MATERIAL_ID, SRF1_MAGIC, chunkOffset, chunksOffset, groundAt, materialOf, parseSurfaceMap, surfaceAreas, surfaceAt } from "../public/js/surface-map.js";
import { SURFACE_NAMES } from "../public/js/surface-looks.js";
import { circuitGuide, parseTrack } from "../public/js/track.js";
import { buildWorldColliders, buildWorldLayout, inferCircuitBiome, packWorldColliders, parseTrackBytes } from "../public/js/world-colliders.js";
import { parseLapLog } from "../src/protocol";
import { replayLap, resetReplayCache } from "../src/replay";
import { STORED, storedTwin, surfaceChunk, v3Twin, version2 } from "../../tools/v3-twin.mjs";

const bytes = path => Uint8Array.from(readFileSync(new URL("../../assets/" + path, import.meta.url)));
const module = new WebAssembly.Module(bytes("practice/ar01.wasm"));
const buffer = b => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
const club2 = bytes("tracks/club/track.bin"), club3 = storedTwin("club");

let built = null;
const colliders3 = () => built ??= buildWorldColliders({ ...parseTrack(buffer(club3)), bytes: club3 });

// The binding names (SYSTEMS.md section 3), in the order of their numbers in a track file.
const BINDING = ["asphalt", "asphalt-new", "asphalt-coarse", "asphalt-polished", "concrete", "paint", "kerb", "turf", "run-off",
  "run-off-abrasive", "grass", "gravel", "sand", "dirt", "grass-grid", "cobbles", "metal", "paint-road"];

describe("the table of materials in the game", () => {
  it("has the binding names, and a picture and a sound for each", () => {
    expect(MATERIALS.materials.map(m => m.name)).toEqual(BINDING);
    const pictures = new Set([...SURFACE_NAMES, "marking", "kerb"]);
    for (const m of MATERIALS.materials) {
      expect(pictures.has(m.picture), `${m.name}: picture ${m.picture}`).toBe(true);
      expect(m.sound.length > 0 && m.sound.every(s => /^[a-zA-Z]+$/.test(s)), `${m.name}: sound`).toBe(true);
    }
    // Materials that are shown or heard as something else until their own picture or sound exists.
    expect(MATERIALS.materials.filter(m => m.pictureStandIn).map(m => m.name)).toEqual(["asphalt-polished", "run-off-abrasive", "grass-grid", "cobbles", "metal", "paint-road"]);
    expect(MATERIALS.materials.filter(m => m.soundStandIn).map(m => m.name)).toEqual(["asphalt-polished", "grass-grid", "cobbles", "metal", "paint-road"]);
    // Paint and kerbs are painted: wet, they lose a little more with speed (physics/src/surface.c).
    expect(MATERIALS.materials.filter(m => m.painted).map(m => m.name)).toEqual(["paint", "kerb", "paint-road"]);
  });

  it("names what the kernel reports under a tyre", () => {
    expect(materialOf(0)).toMatchObject({ name: "asphalt", picture: "asphalt-old", soundName: "oldAsphalt", kind: null });
    expect(materialOf(MATERIAL_ID.kerb | (1 << 8))).toMatchObject({ name: "kerb", kind: "ramped", soundName: "rampedKerb" });
    expect(materialOf(MATERIAL_ID.kerb)).toMatchObject({ kind: "flat", soundName: "flatKerb" });
    expect(materialOf(MATERIAL_ID.gravel)).toMatchObject({ name: "gravel", grip: 0.48, dig: 0.25, loose: true });
    expect(KERB_KINDS.length).toBe(MATERIALS.materials[MATERIAL_ID.kerb].sound.length);
  });
});

describe("a version 3 circuit in the game", () => {
  it("is its version 2 twin for the road, the props and the world built beside it", () => {
    const two = parseTrack(buffer(club2)), three = parseTrack(buffer(club3));
    expect(three.version).toBe(3);
    for (const key of ["center", "up", "tangent", "width", "checkpoints", "spawnIndex", "S", "props"]) expect(three[key], key).toEqual(two[key]);
    // The old file has no TRX1 chunk and takes its landscape from its hash; the new one says which that was.
    expect(two.ext).toBeNull();
    expect(three.ext).toEqual({ v: 1, biome: inferCircuitBiome({ ...two, bytes: club2 }) });
    expect(inferCircuitBiome({ ...three, bytes: club3 })).toBe(inferCircuitBiome({ ...two, bytes: club2 }));
    expect(three.verts).toEqual(two.verts);
    const raw = parseTrackBytes(club3);
    expect(raw.S).toBe(two.S);
    expect(raw.props).toEqual(two.props);
    // What the game builds beside the road is what the referee registers in its kernel, byte for byte. (It is not
    // the world of the version 2 file: the scenery is seeded by the hash of the file, and this is another file.)
    expect(packWorldColliders(buildWorldLayout(raw).worldColliders)).toEqual(packWorldColliders(colliders3()));
    // A rotation circuit carries its TRX1 chunk in front of the map.
    const rot = parseTrack(buffer(storedTwin("rot-916939")));
    expect(rot.ext).toEqual(parseTrack(buffer(Uint8Array.from(readFileSync(version2("rot-916939"))))).ext);
    expect(rot.ext.biome).toBe("moab");
  });

  it("gives its surface map to whoever draws or sounds it", () => {
    expect(parseSurfaceMap(club2)).toBeNull();
    expect(chunksOffset(club2)).toBe(-1);
    const track = parseTrack(buffer(club3)), map = parseSurfaceMap(club3);
    expect(chunksOffset(club3)).toBe(track.chunks);
    expect(map.features).toBe(FEATURE.surface);
    expect(map.stations.length).toBe(track.S);
    expect(map.session).toMatchObject({ air: 25, road: 30 });
    const guide = circuitGuide(track), areas = surfaceAreas(map, guide.distance);
    expect(Object.keys(areas).sort()).toEqual(["asphalt", "asphalt-coarse", "asphalt-new", "concrete", "dirt", "grass", "gravel", "kerb", "paint", "turf"]);
    let kerbed = 0;
    for (let i = 0; i < track.S; i++) {
      const half = track.width[i] / 2, st = map.stations[i];
      expect(["asphalt", "asphalt-new", "asphalt-coarse"]).toContain(MATERIALS.materials[surfaceAt(map, i, 0).material].name);
      expect(MATERIALS.materials[surfaceAt(map, i, half - 0.24).material].name).toBe("paint");
      expect(surfaceAt(map, i, -(half - 0.24)).material).toBe(MATERIAL_ID.paint);
      expect(surfaceAt(map, i, 0).beyond).toBeLessThan(-3);
      expect(surfaceAt(map, i, st.left + 1)).toBeNull();
      const beside = surfaceAt(map, i, half + 0.5);
      if (beside.material === MATERIAL_ID.kerb) { kerbed++; expect(st.limitLeft).toBeCloseTo(half + 1.1, 1); expect(beside.beyond).toBeLessThan(0); }
      else { expect(st.limitLeft).toBeCloseTo(half - 0.135, 1); expect(beside.beyond).toBeGreaterThan(0.6); }
    }
    expect(kerbed).toBeGreaterThan(40);
    expect(MATERIALS.materials[groundAt(map, 1e6, 1e6)].name).toBe("grass"); // club lies in the Eifel
    // Another edition of the table must never be read as this one.
    const other = club3.slice();
    new DataView(other.buffer).setUint16(chunkOffset(other, SRF1_MAGIC) + 8 + 2, 2, true);
    expect(() => parseSurfaceMap(other)).toThrow(/edition/);
  });

  it("has a stored chunk for six circuits", () => {
    for (const name of STORED) {
      const chunk = surfaceChunk(name);
      const twin = v3Twin(Uint8Array.from(readFileSync(version2(name))), chunk);
      expect(chunkOffset(twin, SRF1_MAGIC)).toBeGreaterThan(0);
      expect(parseSurfaceMap(twin).stations.length).toBeGreaterThan(600);
      expect(parseSurfaceMap(v3Twin(Uint8Array.from(readFileSync(version2(name))), chunk, 3)).features).toBe(3);
    }
  });
});

describe("a version 3 circuit in the kernel and at the referee", () => {
  it("drives on the materials of its map, and the referee replays the lap with the world's objects", async () => {
    resetReplayCache();
    const sim = await Sim.instantiate(module);
    sim.loadTrack(club3);
    expect(sim.features()).toBe(FEATURE.surface);
    const track = { ...parseTrack(buffer(club3)), bytes: club3 }, colliders = colliders3();
    const lap = await guideLap(sim, track, { background: true, colliders });
    const log = parseLapLog(lap);
    expect(log.claimedLapTicks).toBeGreaterThan(8000);
    expect(replayLap(module, club3, log, lap)).toMatchObject({ ok: true, lapTicks: log.claimedLapTicks, stateHash: log.finalStateHash });
    // The same pedals on the version 2 twin are another lap: the road is not the same road.
    resetReplayCache();
    expect(replayLap(module, club2, log, lap).ok).toBe(false);

    // Off the road on purpose: the kernel names what each tyre stands on, and voids the lap beyond the limit.
    sim.loadTrack(club3);
    const seen = new Set();
    let status = 0;
    for (let i = 0; i < 3200; i++) {
      status |= sim.step(i > 1200 ? -5200 : 0, i < 2400 ? 42000 : 0, 0, 0);
      for (let w = 0; w < 4; w++) seen.add(materialOf(sim.tireMaterial(w)).name);
    }
    expect([...seen].some(name => ["grass", "dirt", "gravel", "turf"].includes(name)), [...seen].join()).toBe(true);
    expect(status & STATUS.LIMITS).toBeTruthy();
    sim.loadTrack(club2);
    sim.step(0, 0, 0, 0);
    expect(sim.tireMaterial(0)).toBe(0);
  }, 120_000);

  it("drives the car of version 3 where the file asks for it: the battery by the kernel's map, replayed by the referee", async () => {
    resetReplayCache();
    const withCar = storedTwin("club", FEATURE.surface | FEATURE.controls | FEATURE.car2);
    const sim = await Sim.instantiate(module);
    sim.loadTrack(withCar);
    expect(sim.features()).toBe(FEATURE.surface | FEATURE.controls | FEATURE.car2);
    // The guide never presses the button here, and the motor pushes all the same.
    const step = sim.step;
    let pressed = 0, pushed = 0;
    sim.step = (s, t, b, f) => { const status = step.call(sim, s, t, b, f); pressed += f & 16 ? 1 : 0; pushed += sim.boost() > 0.2 ? 1 : 0; return status; };
    const track = { ...parseTrack(buffer(withCar)), bytes: withCar };
    const lap = await guideLap(sim, track, { background: true, colliders: buildWorldColliders(track) });
    const log = parseLapLog(lap);
    expect(pressed).toBe(0);
    expect(pushed).toBeGreaterThan(2000);
    expect(sim.energy()).toBeGreaterThan(0.3);
    expect(replayLap(module, withCar, log, lap)).toMatchObject({ ok: true, lapTicks: log.claimedLapTicks, stateHash: log.finalStateHash });
    // The same pedals without the car bit are another lap: no map, other brakes, other springs.
    resetReplayCache();
    expect(replayLap(module, club3, log, lap).ok).toBe(false);
  }, 120_000);
});
