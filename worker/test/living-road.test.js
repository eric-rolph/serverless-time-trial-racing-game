// The living road of a version 3 circuit (docs/ROAD-SURFACE.md section 8): from the generator's bytes through the kernel
// to the picture, the wheel, the pad and the sound.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FanatecFFB } from "../public/js/ffb.js";
import { guideLap } from "../public/js/guide-lap.js";
import { RoadWatch, ThingWatch, roadPoint, roadThings, roadThingsGeometry, stationDistances } from "../public/js/road-things.js";
import { Sim } from "../public/js/sim.js";
import { Detail } from "../public/js/sound-detail.js";
import { FEATURE, MATERIAL_ID, THING_KINDS, materialOf, parseSurfaceMap, thingCovers } from "../public/js/surface-map.js";
import { buildTrackMeshes, parseTrack } from "../public/js/track.js";
import { parseLapLog } from "../src/protocol";
import { replayLap, resetReplayCache } from "../src/replay";
import { FEATURE_RELIEF, STORED, storedTwin, surfaceChunk, withoutRelief } from "../../tools/v3-twin.mjs";

const module = new WebAssembly.Module(Uint8Array.from(readFileSync(new URL("../../assets/practice/ar01.wasm", import.meta.url))));
const buffer = b => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
const LIVING = 31, PLAIN = 15; // controls, surface, car, tyre, and the relief bit
const circuit = (name, features) => { const bytes = storedTwin(name, features), track = parseTrack(buffer(bytes)); track.bytes ??= bytes; return track; };

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("the map of a living road", () => {
  it("carries levels, kinds of kerb and single things on every stored circuit", () => {
    for (const name of STORED) {
      const track = circuit(name, LIVING), map = parseSurfaceMap(track.bytes), length = stationDistances(track)[track.S];
      expect(map.features & FEATURE.relief, name).toBe(FEATURE.relief);
      expect(map.single.length, name).toBeGreaterThan(20);
      expect(map.single.length, name).toBe(map.things);
      for (const t of map.single) {
        expect(THING_KINDS.indexOf(t.kind), name).toBeGreaterThan(0);
        expect(t.at > 5 && t.at < length - 5 && t.length > 0 && Math.abs(t.height) > 0.001 && Math.abs(t.height) < 0.04, `${name} ${JSON.stringify(t)}`).toBe(true);
        expect(Math.abs(t.lateral) < 8, name).toBe(true);
      }
      expect(map.stations.every(st => st.fine >= 0.3 && st.fine <= 3.5 && st.wave >= 0.3 && st.wave <= 3.5), name).toBe(true);
      const kinds = new Set(map.stations.flatMap(st => Array.from(st.materials, (m, k) => m === MATERIAL_ID.kerb ? st.params[k] : -1)));
      expect(kinds.has(0) && kinds.has(2), `${name}: flat kerbs and rumble strips`).toBe(true);
    }
  });

  it("is taken out of a twin without the relief bit, so that the kernel takes that file too", () => {
    for (const name of STORED) {
      const map = parseSurfaceMap(storedTwin(name, PLAIN));
      expect(map.single).toEqual([]);
      expect(map.stations.every(st => st.fine === 0 && st.wave === 0 && Array.from(st.params).every(p => p <= 1)), name).toBe(true);
      const stripped = withoutRelief(surfaceChunk(name));
      expect(withoutRelief(stripped), name).toEqual(stripped);
    }
  });

  it("is refused by the kernel when its bit is missing", async () => {
    const bytes = storedTwin("club", LIVING).slice(), dv = new DataView(bytes.buffer);
    // Take the bit away and leave the data: the feature word of the SRF1 header.
    const v2 = bytes.length - surfaceChunk("club").length;
    for (let o = v2; o + 16 <= bytes.length; o += 8 + dv.getUint32(o + 4, true)) if (dv.getUint32(o, true) === 0x31465253) dv.setUint32(o + 12, PLAIN, true);
    const sim = await Sim.instantiate(module);
    expect(() => sim.loadTrack(bytes)).toThrow();
  });
});

describe("the picture of a living road", () => {
  const track = circuit("rot-916937", LIVING), map = parseSurfaceMap(track.bytes), distance = stationDistances(track);

  it("draws every joint, patch, trench and cover where the file lays it", () => {
    const { quads } = roadThings(track, map, distance);
    for (const t of map.single.filter(t => ["joint", "patch", "trench", "cover", "slab-joint"].includes(t.kind))) {
      const mine = quads.filter(q => Math.abs((q[0] + q[1]) / 2 - t.at) <= 0.2 + (t.kind === "patch" || t.kind === "trench" ? t.length / 2 : 0));
      expect(mine.length, JSON.stringify(t)).toBeGreaterThan(0);
      if (t.kind !== "patch" && t.kind !== "trench") expect(mine.some(q => Math.abs((q[0] + q[1]) / 2 - t.at) < 1e-6), JSON.stringify(t)).toBe(true);
      const half = 6, wide = t.width ?? 2 * half;
      if (t.width !== null) expect(mine.some(q => Math.abs((q[2] + q[3]) / 2 - t.lateral) <= 0.2 && Math.abs(q[3] - q[2]) <= wide + 0.2), JSON.stringify(t)).toBe(true);
    }
  });

  it("lays its marks on the road's own surface, a centimetre above it", () => {
    const g = roadThingsGeometry(track, map, distance), point = roadPoint(track, distance);
    expect(g.count).toBeGreaterThan(map.single.length / 2);
    expect(g.index.length % 3).toBe(0);
    expect(Math.max(...g.index)).toBeLessThan(g.position.length / 3);
    expect(Array.from(g.position).every(Number.isFinite)).toBe(true);
    const a = point(500, 0, 0), b = point(500, 0, 0.012);
    expect(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])).toBeCloseTo(0.012, 5);
    // The crown: 25 mm lower at the edge than in the middle.
    const edge = point(500, a.half, 0), up = track.up[Math.floor(500 / 2.5)];
    expect((a[0] - edge[0]) * up[0] + (a[1] - edge[1]) * up[1] + (a[2] - edge[2]) * up[2]).toBeCloseTo(0.025, 2);
  });

  it("gives a rumble strip its ribs at the kernel's own phase and a sausage its hump", () => {
    const { quads } = roadThings(circuit("rot-916936", LIVING), parseSurfaceMap(circuit("rot-916936", LIVING).bytes));
    const ribs = quads.filter(q => Math.abs(q[1] - q[0] - 0.12) < 1e-9 && Math.abs(Math.abs(q[3] - q[2]) - 0.8) < 1e-9);
    expect(ribs.length).toBeGreaterThan(500);
    expect(ribs.every(q => Math.abs(((q[0] + q[1]) / 2 / 0.30) % 1 - 0.5) < 1e-6)).toBe(true);
    expect(quads.some(q => q[6] === 0.052)).toBe(true);
  });
});

describe("the track's own picture", () => {
  it("holds the marks of a living road and no longer draws the seam every 42 m", () => {
    // A canvas that takes every call, as worker/test/surface-looks.test.js has it: the textures are not looked at here.
    const image = (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }), stops = () => ({ addColorStop() {} });
    const own = { createImageData: image, getImageData: (_x, _y, w, h) => image(w, h), createLinearGradient: stops, createRadialGradient: stops, measureText: () => ({ width: 20 }), createPattern: () => ({}) };
    vi.stubGlobal("document", { createElement: () => ({ getContext: () => new Proxy(own, { get: (target, key) => target[key] ?? (() => {}) }) }) });
    const living = buildTrackMeshes(circuit("club", LIVING)), plain = buildTrackMeshes(circuit("club", PLAIN));
    const marks = living.getObjectByName("road-things");
    expect(marks.geometry.attributes.position.count).toBeGreaterThan(400);
    expect(marks.geometry.attributes.color.itemSize).toBe(4);
    expect(marks.material.transparent && marks.material.vertexColors && marks.material.depthWrite === false).toBe(true);
    expect(plain.getObjectByName("road-things")).toBeUndefined();
    const uniform = group => { let v = null; group.traverse(o => { for (const m of [].concat(o.material ?? [])) for (const u of [m.uniforms, m.userData?.uniforms, m.userData?.shader?.uniforms]) if (u?.uSeamShow) v = u.uSeamShow.value; }); return v; };
    const a = uniform(living), b = uniform(plain);
    if (a !== null || b !== null) expect([a, b]).toEqual([0, 1]); // the uniform is reachable only where the material keeps its list
  }, 120000);
});

describe("a wheel that reaches a single thing", () => {
  const thing = { kind: "joint", at: 100, lateral: 0, length: 0.5, width: null, skew: 0.2, height: -0.004, edge: 0.4 };

  it("is told once, per wheel, and again on the next lap", () => {
    expect(thingCovers(thing, 100.1, 2, 6)).toBe(false); // the joint leans: 0.4 m further on at 2 m to the left
    expect(thingCovers(thing, 100.4, 2, 6)).toBe(true);
    const watch = new ThingWatch({ single: [thing] }, 4000), seen = [];
    for (let lap = 0; lap < 2; lap++) for (let s = 95; s < 105; s += 0.15) {
      seen.push(...watch.crossed(0, s, 0, 6));
      seen.push(...watch.crossed(1, s - 0.05, 2, 6));
    }
    expect(seen.length).toBe(4);
    const cover = { kind: "cover", at: 50, lateral: -3, length: 0.7, width: 0.7, skew: 0, height: -0.006, edge: 0.08 };
    const beside = new ThingWatch({ single: [cover] }, 4000);
    let hits = 0;
    for (let s = 48; s < 52; s += 0.1) hits += beside.crossed(0, s, -3.1, 6).length + 10 * beside.crossed(1, s, -1.5, 6).length;
    expect(hits).toBe(1);
  });

  it("is heard, each kind with its own sound, on the side of the car it is on", () => {
    const calls = [], a = { ctx: { currentTime: 0 }, noiseBuf: {}, roadStereo: ["L", "R"], burst: (...x) => calls.push(["burst", ...x]), knock: (...x) => calls.push(["knock", ...x]) };
    const d = new Detail(a);
    d.thing("cover", 1, true);
    expect(calls.map(c => c[0]).sort()).toEqual(["burst", "knock"]);
    expect(calls.every(c => c.at(-1) === "L")).toBe(true);
    const cover = calls.find(c => c[0] === "knock")[1];
    calls.length = 0;
    d.thing("hump", 1, false);
    expect(calls.length).toBe(1);
    expect(calls[0][1]).toBeLessThan(cover / 3);
    expect(calls[0].at(-1)).toBe("R");
    calls.length = 0;
    d.thing("joint", 0, true);
    expect(calls).toEqual([]);
  });

  it("is found from the wheels of a car on the circuit", () => {
    const track = circuit("club", LIVING), map = parseSurfaceMap(track.bytes), watch = new RoadWatch(track, map), distance = stationDistances(track), point = roadPoint(track, distance);
    const joint = map.single.find(t => t.kind === "joint" && t.width === null), heard = [];
    const at = watch.locate(point(joint.at + 0.4, 1.5, 0), Math.floor(joint.at / distance[track.S] * track.S));
    expect(at[0]).toBeCloseTo(joint.at + 0.4, 0);
    expect(at[1]).toBeCloseTo(1.5, 1);
    for (let s = joint.at - 4; s < joint.at + 4; s += 0.2) {
      const wheels = [[-0.8, 1.6], [0.8, 1.6], [-0.8, -1.6], [0.8, -1.6]].map(([l, back]) => ({ pos: Array.from(point(s + back, l, 0)) }));
      watch.tick({ speed: 50, lapProgress: s / distance[track.S], wheels }, [3000, 3000, 3000, 0], (t, w, left) => heard.push([t.kind, w, left]));
    }
    expect(heard.filter(h => h[0] === "joint").map(h => h[1]).sort()).toEqual([0, 1, 2]); // the wheel in the air is not heard
    expect(heard.find(h => h[1] === 1)[2]).toBe(true);
  });
});

describe("the sound of the ground on a circuit with a surface map", () => {
  it("is the material of the kernel's table, not the old three-way answer", () => {
    const g = { kerb: [0, 0, 0, 0], grit: [0, 0, 0, 0], paving: [0, 0, 0, 0], off: [0, 0, 0, 0] };
    const d = new Detail({ ctx: { currentTime: 0 }, surfaces: g, _kerbHit: [0, 0, 0, 0], roadStereo: [{}, {}], burst() {} });
    const mapped = code => ({ features: () => 2, tireMaterial: () => code });
    const name = sim => { d.map(0, 0, {}, null, sim, true, 1); return d.wheels[0].explicit; };
    expect(name(mapped(MATERIAL_ID["asphalt-coarse"]))).toBe("coarseAsphalt"); // number 2: it used to sound as grass
    expect(name(mapped(MATERIAL_ID["asphalt-new"]))).toBe("freshAsphalt"); // number 1: it used to sound as a rumble strip
    expect(name(mapped(MATERIAL_ID.asphalt))).toBe("oldAsphalt");
    expect(name(mapped(MATERIAL_ID.grass))).toBe("grass");
    expect([0, 1, 2, 3].map(kind => name(mapped(MATERIAL_ID.kerb | (kind << 8))))).toEqual(["flatKerb", "rampedKerb", "rumbleKerb", "sausageKerb"]);
    expect(materialOf(MATERIAL_ID.kerb | (3 << 8)).kind).toBe("sausage");
    // A circuit without a map keeps what it had.
    expect(name({ features: () => 0, tireMaterial: () => 0 })).toBe("freshAsphalt");
  });
});

describe("the wheel on a living road", () => {
  function rig() {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const device = { collections: [{ outputReports: [{ reportId: 9 }] }], sendReport: vi.fn(async () => {}), close: vi.fn(async () => {}) };
    const ffb = new FanatecFFB(device);
    return { ffb, device, advance: ms => { now += ms; } };
  }
  const hints = { speedMps: 60, steer: 0, rawSteer: 0, kerbDelta: 0 };
  // The cues that come on top of the rack, in N m, tick by tick over a second.
  const cues = (ffb, more = {}) => {
    const out = [];
    for (let i = 0; i < 400; i++) {
      const before = ffb._tactileImpulse;
      ffb.sample(0, .0025, { ...hints, ...more, kerbDelta: more.kerb ? (i % 40 < 20 ? 1 : -1) : 0 });
      out.push((ffb._tactileImpulse - before) / .0025);
    }
    return out;
  };
  const rms = a => Math.sqrt(a.reduce((s, x) => s + x * x, 0) / a.length), mean = a => a.reduce((s, x) => s + x, 0) / a.length;

  it("gets the grain of the ground: small, zero in the mean, by texture and load, and none in the clean mode", () => {
    const { ffb } = rig();
    ffb.livingRoad = true; ffb.roadTexture = 1; ffb.frontLoadN = 4000;
    const plain = cues(ffb);
    expect(rms(plain)).toBeGreaterThan(0.03);
    expect(rms(plain)).toBeLessThan(0.09);
    expect(Math.max(...plain.map(Math.abs))).toBeLessThan(0.12);
    expect(Math.abs(mean(plain))).toBeLessThan(0.01);
    ffb.roadTexture = 1.55;
    const coarse = rms(cues(ffb));
    expect(coarse / rms(plain)).toBeGreaterThan(1.3);
    ffb.frontLoadN = 1000;
    expect(rms(cues(ffb)) / coarse).toBeCloseTo(0.5, 0);
    ffb.roadTexture = 0;
    expect(rms(cues(ffb))).toBe(0);
    ffb.roadTexture = 1; ffb.pureRack = true;
    expect(rms(cues(ffb))).toBe(0);
    ffb.pureRack = false; ffb.livingRoad = false;
    expect(rms(cues(ffb))).toBe(0);
  });

  it("gets less of the kerb punch that stood in for the road", () => {
    const a = rig().ffb, b = rig().ffb;
    b.livingRoad = true;
    const old = rms(cues(a, { kerb: true })), living = rms(cues(b, { kerb: true }));
    expect(old).toBeGreaterThan(0.2);
    expect(living / old).toBeCloseTo(0.4, 1);
  });

  it("counts the reports that really leave and how long a write takes", async () => {
    const { ffb, device, advance } = rig();
    expect(ffb.reportHz).toBe(0);
    device.sendReport.mockImplementation(async () => { advance(1.5); });
    for (let i = 0; i < 200; i++) {
      for (let k = 0; k < 3; k++) ffb.sample(4 + (i % 2), .0025, { speedMps: 50, steer: .1, rawSteer: .1 });
      advance(8);
      ffb.flush();
      await Promise.resolve(); await Promise.resolve();
    }
    expect(device.sendReport.mock.calls.length).toBeGreaterThan(150);
    expect(ffb.reportHz).toBeGreaterThan(95);
    expect(ffb.reportHz).toBeLessThan(115); // 8 ms asked for, 9.5 ms had: a write of 1.5 ms holds the next one back
    expect(ffb.writeMs).toBeCloseTo(1.5, 1);
  });
});

describe("a lap on a living road", () => {
  it("is driven by the guide within one per cent of the lap without it, twice to the same bit, and the referee agrees", async () => {
    const living = circuit("club", LIVING), plain = circuit("club", PLAIN);
    const run = async track => { const sim = await Sim.instantiate(module); const log = await guideLap(sim, track, { background: true }); return { sim, log, ticks: sim.lapTimeTicks(), hash: sim.stateHash() }; };
    const a = await run(living), b = await run(living), c = await run(plain);
    expect(a.ticks).toBe(b.ticks);
    expect(a.hash).toBe(b.hash);
    expect(a.hash).not.toBe(c.hash);
    expect(Math.abs(a.ticks - c.ticks) / c.ticks).toBeLessThan(0.01);
    resetReplayCache();
    const log = parseLapLog(a.log);
    expect(replayLap(module, living.bytes, log, a.log)).toMatchObject({ ok: true, lapTicks: log.claimedLapTicks, stateHash: log.finalStateHash });
  }, 120000);

  it("tells how rough the ground under each tyre is", async () => {
    const track = circuit("rot-916937", LIVING), sim = await Sim.instantiate(module), seen = new Set(), step = sim.step.bind(sim);
    expect(sim.tireTexture(0)).toBe(0);
    sim.step = (...a) => { const r = step(...a); seen.add(Math.round(sim.tireTexture(1) * 100) / 100); return r; };
    await guideLap(sim, track, { background: true });
    const values = [...seen].filter(v => v > 0);
    expect(values.length).toBeGreaterThan(20);
    expect(Math.min(...values)).toBeGreaterThan(0.25);
    expect(Math.max(...values)).toBeLessThan(4);
    expect(Math.max(...values) / Math.min(...values)).toBeGreaterThan(2);
    const old = await Sim.instantiate(module);
    old.loadTrack(circuit("rot-916937", PLAIN).bytes);
    for (let i = 0; i < 400; i++) old.step(0, 0, 0, 0);
    expect(old.tireTexture(0)).toBe(0);
  }, 120000);
});
