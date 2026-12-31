// The living road of a version 3 circuit (docs/ROAD-SURFACE.md section 8): from the generator's bytes through the kernel
// to the picture, the wheel, the pad and the sound.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FanatecFFB } from "../public/js/ffb.js";
import { guideLap } from "../public/js/guide-lap.js";
import { GamepadHaptics, kerbUnder } from "../public/js/haptics.js";
import { kerbShare } from "../public/js/kerb-profile.js";
import { RoadWatch, ThingWatch, roadPoint, roadThings, roadThingsGeometry, stationDistances } from "../public/js/road-things.js";
import { Sim } from "../public/js/sim.js";
import { Detail } from "../public/js/sound-detail.js";
import { FEATURE, MATERIAL_ID, THING_KINDS, kerbKinds, materialOf, parseSurfaceMap, thingCovers } from "../public/js/surface-map.js";
import { buildTrackMeshes, kerbRuns, parseTrack } from "../public/js/track.js";
import { buildWorldLayout, parseTrackBytes } from "../public/js/world-colliders.js";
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
      expect(map.stations.every(st => st.fine >= 0.29 && st.fine <= 3.5 && st.wave >= 0.3 && st.wave <= 3.5), name).toBe(true);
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

  it("tells the shader where in its mark every corner lies and which way the road runs, so that a far line can be widened", () => {
    const g = roadThingsGeometry(track, map, distance), corners = g.position.length / 3;
    expect(g.box.length).toBe(4 * corners);
    expect(g.along.length).toBe(4 * corners);
    for (let i = 0; i < corners; i++) {
      const [x, , long, wide] = g.box.subarray(4 * i, 4 * i + 4), [a, b, c, end] = g.along.subarray(4 * i, 4 * i + 4);
      expect(long > 0.03 && wide > 0.3).toBe(true);
      expect(Math.hypot(a, b, c)).toBeCloseTo(1, 3);
      expect(end === 0 || Math.abs(x - end * long) < 1e-3).toBe(true); // only the first and the last row may move
    }
  });
});

// A canvas that takes every call, as worker/test/surface-looks.test.js has it: the textures are not looked at here.
function canvas() {
  const image = (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }), stops = () => ({ addColorStop() {} });
  const own = { createImageData: image, getImageData: (_x, _y, w, h) => image(w, h), createLinearGradient: stops, createRadialGradient: stops, measureText: () => ({ width: 20 }), createPattern: () => ({}) };
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => new Proxy(own, { get: (target, key) => target[key] ?? (() => {}) }) }) });
}

describe("the kerbs of a living road", () => {
  const track = circuit("rot-916936", LIVING), kinds = kerbKinds(parseSurfaceMap(track.bytes)), distance = stationDistances(track);

  it("lie as wide and as long as the kernel has them, rumble strips with ribs at its phase, sausages 50 mm high on the kerb's back", () => {
    canvas();
    const g = buildTrackMeshes(track).getObjectByName("Kerbs").geometry, pos = g.attributes.position.array, kind = g.attributes.aKerb.array;
    const watch = new RoadWatch(track, { single: [] }, distance), centre = track.center, corners = [];
    for (let i = 0; i < pos.length / 3; i++) {
      const p = [pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]];
      let best = 0, far = Infinity;
      for (let s = 0; s < track.S; s++) { const d = (centre[s][0] - p[0]) ** 2 + (centre[s][2] - p[2]) ** 2; if (d < far) { far = d; best = s; } }
      const [s, lateral, half] = watch.locate(p, best), up = track.up[best], c = centre[best];
      corners.push({ s, side: lateral > 0 ? 0 : 1, over: Math.abs(lateral) - half, high: (p[0] - c[0]) * up[0] + (p[1] - c[1]) * up[1] + (p[2] - c[2]) * up[2], raised: kind[3 * i], ribs: kind[3 * i + 1], phase: kind[3 * i + 2] });
    }
    const strips = kerbRuns(kinds, 2), ribbed = corners.filter(c => c.ribs > 0.98);
    expect(strips.length).toBeGreaterThan(8);
    for (const { start, len, sign } of strips) for (const at of [start, start + len - 1]) { // both ends of every strip, over its whole width
      const here = ribbed.filter(c => c.side === (sign > 0 ? 0 : 1) && Math.abs(c.s - distance[at % track.S]) < 0.35);
      expect(Math.max(...here.map(c => c.over)), `strip at ${at}`).toBeGreaterThan(0.9);
      expect(Math.min(...here.map(c => c.over)), `strip at ${at}`).toBeLessThan(0.1);
    }
    // deepest half a period after every 0.30 m from the start line: the phase of a corner is its place along the road
    // (measured from the nearest station's own direction, which in a bend misses by centimetres; a wrong phase would miss by 75 mm in the mean)
    const miss = ribbed.map(c => Math.abs((((c.phase - c.s / 0.30) % 1) + 1.5) % 1 - 0.5) * 0.30);
    expect(miss.reduce((a, b) => a + b, 0) / miss.length).toBeLessThan(0.03);
    const flat = kerbRuns(kinds, 0)[0], bare = corners.filter(c => c.raised === 0 && c.side === (flat.sign > 0 ? 0 : 1) && c.s > distance[flat.start] && c.s < distance[flat.start] + 5);
    expect(bare.length).toBeGreaterThan(20);
    expect(bare.every(c => c.ribs === 0)).toBe(true);
    const rolls = kerbRuns(kinds, 3);
    expect(rolls.length).toBeGreaterThan(0);
    for (const { start, len, sign } of rolls) {
      const middle = distance[start + (len >> 1)], roll = corners.filter(c => c.raised < 0 && c.side === (sign > 0 ? 0 : 1) && Math.abs(c.s - middle) < 1.5);
      expect(Math.max(...roll.map(c => c.over)) - Math.min(...roll.map(c => c.over))).toBeGreaterThan(0.4);
      const crest = roll.filter(c => Math.abs(c.over - 0.86) < 0.03).map(c => c.high), foot = roll.filter(c => Math.abs(c.over - 0.66) < 0.02).map(c => c.high);
      const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
      expect(mean(crest) - mean(foot)).toBeGreaterThan(0.045);
      expect(mean(crest)).toBeGreaterThan(0.05); // it stands above the road, the kerb in front of it at most 3 cm
    }
  }, 120000);

  it("ease from one kind to the next as the kernel does", () => {
    expect(kerbShare([2, -1], 0, 0, 2)).toBe(1);
    expect(kerbShare([2, -1], 0, 0.5, 2)).toBeCloseTo(0.5, 6);
    expect(kerbShare([-1, 2], 0, 0.25, 0, 2)).toBeCloseTo(0.15625, 6);
    expect(kerbShare([0, 2], 0, 0.3, 0, 2)).toBeCloseTo(1, 6);
  });

  it("keep the bollards out of the sausages", () => {
    const layout = buildWorldLayout(parseTrackBytes(track.bytes)), watch = new RoadWatch(track, { single: [] }, distance);
    let beside = 0;
    for (const item of layout.items.filter(i => i.tag === "flex_bollard")) {
      let best = 0, far = Infinity;
      for (let s = 0; s < track.S; s++) { const d = Math.hypot(track.center[s][0] - item.pos[0], track.center[s][2] - item.pos[2]); if (d < far) { far = d; best = s; } }
      const [, lateral, half] = watch.locate(item.pos, best);
      if (kinds[lateral > 0 ? 0 : 1][best] !== 3) continue;
      beside++;
      expect(Math.abs(lateral) - half - 0.12).toBeGreaterThan(1.06 + 0.3); // sausage to 1.06 m, bollard 12 cm to each side of its middle
    }
    expect(beside).toBeGreaterThan(0);
  }, 60000);
});

describe("the track's own picture", () => {
  it("holds the marks of a living road and no longer draws the seam every 42 m", () => {
    canvas();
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
    // A circuit without a map says nothing here: road, kerb or grass, as before.
    expect(name({ features: () => 0, tireMaterial: () => 0 })).toBeNull();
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

  // Kinds as haptics.js counts them: 1 flat paint, 2 teeth, 3 rumble strip, 4 sausage.
  const ground = (right, left) => ({ tireTexture: i => (i % 2 ? left : right) === null ? 0 : 0.3, tireMaterial: i => { const k = i % 2 ? left : right; return k ? MATERIAL_ID.kerb | ((k - 1) << 8) : 0; } });
  const on = (kind, speedMps, left = false) => {
    const { ffb } = rig();
    ffb.livingRoad = true;
    ffb.ground(left ? ground(0, kind) : ground(kind, 0), [4000, 4000]);
    cues(ffb, { speedMps }); // the first second runs in
    return cues(ffb, { speedMps });
  };
  const share = (a, limit) => a.filter(x => Math.abs(x) > limit).length / a.length;

  it("gives every kind of kerb its own rhythm, at every speed, small and around zero", () => {
    for (const v of [17, 28, 42, 56, 90]) {
      const [flat, teeth, rumble, sausage] = [1, 2, 3, 4].map(k => on(k, v));
      expect(rms(rumble), `${v} m/s`).toBeGreaterThan(3.5 * rms(flat));
      expect(rms(rumble), `${v} m/s`).toBeGreaterThan(3.5 * rms(on(0, v))); // the grain of asphalt does not hide it
      expect(share(rumble, 0.1)).toBeGreaterThan(0.8); // a strip hums without a pause, teeth and sausage have theirs
      expect(share(teeth, 0.1)).toBeGreaterThan(0.35);
      expect(share(teeth, 0.1)).toBeLessThan(0.65);
      expect(share(sausage, 0.1)).toBeLessThan(0.45);
      expect(Math.max(...sausage)).toBeGreaterThan(1.3 * Math.max(...rumble));
      for (const a of [flat, teeth, rumble, sausage]) {
        expect(Math.max(...a.map(Math.abs))).toBeLessThan(1.1);
        expect(Math.abs(mean(a))).toBeLessThan(0.02);
      }
      // Its pitch is one that a hundred reports a second can carry
      let turns = 0;
      for (let i = 1; i < rumble.length; i++) if (rumble[i - 1] < 0 && rumble[i] >= 0) turns++;
      expect(turns).toBeGreaterThanOrEqual(20);
      expect(turns).toBeLessThanOrEqual(45);
    }
  });

  it("begins a beat with a push away from the kerb, says nothing off it, and stays out of the clean mode and of older roads", () => {
    const first = a => a.find((x, i) => i > 8 && Math.abs(x) > 0.2 && a.slice(i - 8, i - 1).every(y => Math.abs(y) < 0.05)); // after a pause
    expect(first(on(4, 40, false))).toBeLessThan(0); // a kerb on the right: the rim is pushed to the left
    expect(first(on(4, 40, true))).toBeGreaterThan(0);
    const { ffb } = rig();
    ffb.livingRoad = true;
    ffb.ground(ground(3, 0), [4000, 4000]);
    expect(rms(cues(ffb))).toBeGreaterThan(0.3);
    ffb.pureRack = true;
    expect(rms(cues(ffb))).toBe(0);
    ffb.pureRack = false; ffb.livingRoad = false;
    cues(ffb);
    expect(rms(cues(ffb))).toBe(0);
    expect(kerbUnder(ground(null, 3), 0)).toBe(0); // no texture: in the air, on grass, or a circuit without a living road
    expect(kerbUnder(ground(null, 3), 1)).toBe(3);
  });

  it("lets a pad tell the kinds apart at speed, where the springs hardly move", () => {
    const actuator = { effects: ["trigger-rumble"], playEffect: async () => {}, reset() {} }, pad = { connected: true, mapping: "standard", vibrationActuator: actuator };
    const wheels = Array.from({ length: 4 }, () => ({ compression: 0.05, slipAngle: 0, slipRatio: 0 }));
    const play = kind => {
      const h = new GamepadHaptics(), strong = [], weak = [], left = [];
      for (let i = 0; i < 120; i++) {
        for (let k = 0; k < 7; k++) h.ground(ground(0, kind));
        h.update({ pads: [pad], state: { speed: 50, wheels }, dtSec: 1 / 60, nowMs: 1000 + i * 16.7, brake: 0, throttle: 0 });
        strong.push(h.activeStrong); weak.push(h.activeWeak); left.push(h.activeLeftTrigger - h.activeRightTrigger);
      }
      return { strong: mean(strong), most: Math.max(...strong), weak: mean(weak), beats: strong.filter((x, i) => i && x > 0.2 && strong[i - 1] <= 0.2).length, left: Math.max(...left) };
    };
    const [none, flat, teeth, rumble, sausage] = [0, 1, 2, 3, 4].map(play);
    expect(none.strong + none.weak).toBe(0);
    expect(rumble.weak).toBeGreaterThan(4 * flat.weak);
    expect(flat.weak).toBeGreaterThan(0.01);
    expect(rumble.beats).toBe(0);
    expect(teeth.beats).toBeGreaterThan(12); // two seconds: eight or nine knocks in each
    expect(sausage.beats).toBeGreaterThan(8); // two thumps each, four times a second
    expect(sausage.most).toBeGreaterThan(1.5 * teeth.most);
    expect(rumble.left).toBeGreaterThan(0.1); // the trigger of the side that is on the kerb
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
    expect(Math.min(...values)).toBeGreaterThan(0.12); // new asphalt where the cars pull away: smooth, never glass
    expect(Math.max(...values)).toBeLessThan(4);
    expect(Math.max(...values) / Math.min(...values)).toBeGreaterThan(2);
    const old = await Sim.instantiate(module);
    old.loadTrack(circuit("rot-916937", PLAIN).bytes);
    for (let i = 0; i < 400; i++) old.step(0, 0, 0, 0);
    expect(old.tireTexture(0)).toBe(0);
  }, 120000);
});
