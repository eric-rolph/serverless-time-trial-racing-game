import { describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { EngineAudio } from "../public/js/audio.js";
import { wheelSurfaces } from "../public/js/acoustics.js";
import { TiresRoadSynth } from "../public/js/tires-road.js";
import { SURFACES } from "../public/js/surface-catalog.js";
import { basin, Runoff, TirePickup } from "../public/js/surface-geometry.js";
import { HUB_F, HUB_R, HUB_X } from "../public/js/car-size.js";
import { roadContact } from "../public/js/wheel-contact.js";
import { driverWheelIndices } from "../public/js/telemetry.js";

const wheels = () => Array.from({ length: 4 }, () => ({ slipAngle: 0, slipRatio: 0 }));
const straight = () => {
  const samples = fn => Array.from({ length: 64 }, (_, i) => fn(i));
  return { center: samples(i => [0,0,2*i]), width: samples(() => 12), tangent: samples(() => [0,0,1]),
    up: samples(() => [0,1,0]), painted: new Uint8Array(128) };
};

describe("ground at the four contact patches", () => {
  const car = (...x) => ({ pos: [0,.35,24], wheels: x.map(v => ({ pos: [v,.35,24] })) });
  const sample = (track, state, map, wet = 0, kerbs = null) =>
    wheelSurfaces(track, state, null, new Float32Array(4), kerbs, map, wet);

  it("keeps the white line and hard margin clear, then follows the rendered soil and cobbles", () => {
    const t = straight(), map = new Runoff();
    const out = sample(t, car(6.2,6.46,-6.46,-6.9), map);
    expect([...out]).toEqual([0,.5,.5,1]);
    const city = new Runoff({ paveAt: (x,z) => z === 24 ? x : 1 });
    sample(t, car(-6.2,-6.4,-6.65,6.7), city);
    expect([...city.off]).toEqual([0,.5,1,1]);
    expect([...city.town]).toEqual([0,1,1,0]);
    expect([...city.stones]).toEqual([0,0,0,0]);
  });

  it("interpolates the actual gravel triangle and excludes the verge before it and the deck above", () => {
    const t = straight(), map = new Runoff({ gravel: {
      xyz: [8,0,22, 8,0,28, 11,0,22], index: [0,1,2], depth: [.5,0,.5,0,.5,0],
    } });
    const state = car(7.9,8.2,9,10.1);
    state.wheels[2].pos[1] = 5;
    expect([...sample(t, state, map)]).toEqual([1,2,1,1]);
    map.bed.depth[0] = map.bed.depth[2] = -.42;
    expect(map.gravelAt(8,.3,24)).toBeCloseTo(0);
    expect(map.gravelAt(8.9,.3,24)).toBeCloseTo(.49,1);
  });

  it("uses the width at each axle and the actual side of the painted or raised kerb", () => {
    const t = straight(), state = car(6.75,-6.75,6.75,-6.75), k = new Float32Array(4);
    t.painted[24] = 1;
    const map = new Runoff({ kappa: new Float32Array(64) });
    t.width[11] = 16;
    state.wheels[2].pos[2] = state.wheels[3].pos[2] = 23;
    expect([...sample(t,state,map,0,k)]).toEqual([0,1,0,0]);
    expect(k[0]).toBeCloseTo(.45);
    expect(k[1]).toBe(0);
    map.kappa.fill(.03);
    sample(t,state,map,0,k);
    expect([...k]).toEqual([1,1,0,0]);
  });

  it("reconstructs replay hubs in driver order if the recording only has the chassis", () => {
    const t = straight(), map = new Runoff();
    const state = { wheels: wheels(), pos: [5.9,.38,24], quat: [0,0,0,1] };
    expect([...sample(t,state,map)]).toEqual([1,0,1,0]);
    state.quat = [0,1,0,0];
    expect([...sample(t,state,map)]).toEqual([0,1,0,1]);
    state.wheels[1].contact = false;
    state.wheels[3].load = 0;
    expect([...sample(t,state,map)]).toEqual([0,0,0,0]);
  });

  it("reacquires the correct bridge deck and nearby straight after replay seeks", () => {
    const t = straight(), g = new EngineAudio().surfaces;
    for (let i=32; i<64; i++) {
      t.center[i] = [0,8,2*(i-32)];
      t.width[i] = 16;
    }
    const s = car(6.8,-6.8,6.8,-6.8);
    g.world(t);
    s.tick = 500;
    expect([...sample(t,s,g.map)]).toEqual([1,1,1,1]);
    s.pos[1] = 8.35;
    for (const w of s.wheels) w.pos[1] = 8.35;
    s.tick = 30;
    expect([...sample(t,s,g.map)]).toEqual([0,0,0,0]);
    expect(g.map.station).toBe(44);
    g.clear();
    s.pos[1] = .35;
    for (const w of s.wheels) w.pos[1] = .35;
    s.tick = 36;
    sample(t,s,g.map);
    expect(g.map.station).toBe(12);
  });

  it("follows wet basins at the road margin without splashing on dry, unloaded or unpaved ground", () => {
    const t = straight(), map = new Runoff(), s = car(5.7,0,5.7,7);
    s.wheels[2].load = 0;
    expect(basin(5.7,24,.95)).toBeGreaterThan(.9);
    sample(t,s,map,1);
    expect(map.pool[0]).toBeCloseTo(basin(5.7,24,.95));
    expect([...map.pool.slice(1)]).toEqual([0,0,0]);
    sample(t,s,map);
    expect([...map.pool]).toEqual([0,0,0,0]);
  });

  it("matches the drawn rubber distribution at the edge and through a bend on either side", () => {
    const t = straight(), lineOff = new Float32Array(64), map = new Runoff({ lineOff });
    const s = car(5.5,4.2,-4.2,-5.5);
    sample(t,s,map);
    expect([...map.rubber]).toEqual([1,.5,.5,1]);
    // Interpolate the signed racing line, not its magnitude or the centreline.
    lineOff[12] = 4.25;
    lineOff[13] = 2.75;
    s.wheels[1].pos[2] = 25;
    sample(t,s,map);
    expect([...map.rubber]).toEqual([0,0,.5,1]);
    lineOff.fill(-4.25);
    sample(t,s,map);
    expect([...map.rubber]).toEqual([1,.5,0,0]);
    sample(t,car(6.2,0,-6.2,-1.5),map);
    expect([...map.rubber]).toEqual([0,0,0,0]);
  });

  it("keeps both tracks clean in a signed groove, then dirties only the outer pair in either direction", () => {
    for (const side of [-1,1]) for (const dir of [-1,1]) for (const first of [-1,1]) {
      const t = straight(), lineOff = new Float32Array(64).fill(4 * side);
      const pickup = new TirePickup(t, { lineOff });
      const {g} = rig({ runoff: { lineOff } });
      const s = { speed: 35, tick: 0, pos: [4*side,.35,24], quat: dir > 0 ? [0,0,0,1] : [0,1,0,0],
        wheels: wheels().map((w,i) => ({ ...w, load: 1, pos: [
          4*side + first*dir*(i%2 ? -HUB_X : HUB_X), .35, 24 + dir*(i < 2 ? HUB_F : HUB_R),
        ] })) };
      const step = () => {
        s.tick += 20;
        sample(t,s,g.map);
        pickup.begin(s,.05,0,false);
        expect([...pickup.coverage]).toEqual([...g.map.rubber]);
        const fresh = s.wheels.map((_,i) => pickup.contact(i,true,0));
        g.marbles(driverWheelIndices(s),35,0,.05);
        return fresh;
      };
      for (let i=0; i<10; i++) expect(step()).toEqual([0,0,0,0]);
      expect([...pickup.tread]).toEqual([0,0,0,0]);
      expect(pickup.body).toBe(0);
      expect([...g.pickup]).toEqual([0,0,0,0]);
      lineOff.fill(2.5 * side);
      s.pos[0] += .62*side;
      for (const w of s.wheels) w.pos[0] += .62*side;
      const fresh = step();
      const dirty = first*dir === side ? [true,false,true,false] : [false,true,false,true];
      expect(fresh.map(Boolean)).toEqual(dirty);
      expect([...pickup.tread].map(Boolean)).toEqual(dirty);
      expect(pickup.body).toBeCloseTo(.46,5);
      expect(g.balance).toBe(-side*dir);
    }
  });

  it("keeps genuine tread deposits through a lift, then scrubs individual tyres over clean asphalt", () => {
    const t = straight(), pickup = new TirePickup(t);
    const s = { ...car(5.5,5.5,5.5,5.5), speed: 35 };
    const step = (dt=.05,wet=0,pit=false,flags=0,materials=[]) => {
      pickup.begin(s,dt,wet,pit);
      return s.wheels.map((w,i) => pickup.contact(i,roadContact(w,i,w.load,flags),0,materials[i]));
    };
    for (const w of s.wheels) w.load = 1;
    for (let i=0; i<10; i++) step();
    const dirty = pickup.tread[0];
    expect(dirty).toBeCloseTo(.49,5);
    expect(pickup.body).toBe(1);
    s.wheels[0].load = 0;
    s.wheels[1].contact = false;
    s.wheels[2].detached = true;
    expect(step(.05,0,false,1<<13)).toEqual([0,0,0,0]);
    expect([...pickup.tread]).toEqual([dirty,dirty,dirty,dirty]);
    expect(pickup.body).toBe(0);
    s.wheels = car(0,5.5,5.5,5.5).wheels;
    for (const w of s.wheels) w.load = 1;
    expect(step(.05,0,false,0,[0,1,2,null])).toEqual([0,0,0,1]);
    expect(pickup.body).toBe(.25);
    expect(pickup.tread[0]).toBeCloseTo(dirty-.013,5);
    expect(pickup.tread[3]).toBeGreaterThan(dirty);
    const before = [...pickup.tread];
    expect(step(0)).toEqual([0,0,0,0]);
    expect([...pickup.tread]).toEqual(before);
    expect(step(.05,.35)).toEqual([0,0,0,0]);
    expect(step(.05,0,true)).toEqual([0,0,0,0]);
    s.speed = 26.5;
    expect(step()).toEqual([0,0,0,0]);
    pickup.reset();
    expect([...pickup.tread]).toEqual([0,0,0,0]);
  });

  it("rejects kerb footprints, runoff, missing hubs and wet road in both maps", () => {
    const t = straight(), map = new Runoff(), pickup = new TirePickup(t);
    t.painted.fill(1);
    const s = { ...car(5.9,-5.9,6.8,-5.5), speed: 40 };
    for (const wet of [0,.35,1]) {
      sample(t,s,map,wet);
      pickup.begin(s,.05,wet,false);
      expect([...map.rubber]).toEqual([0,0,0,wet ? 0 : 1]);
      expect(pickup.contact(3,true,0)).toBe(wet ? 0 : 1);
    }
    s.pos[0] = -5.5;
    delete s.wheels[3].pos;
    sample(t,s,map);
    expect(map.rubber[3]).toBe(0);
  });

  it("collects soil outside and rubber inside the same road edge, regardless of the chassis flag", () => {
    for (const side of [-1,1]) for (const offset of [5.95,6.60]) {
      const t = straight(), p = new TirePickup(t), {g} = rig();
      const x = side*offset;
      const s = { ...car(x+HUB_X,x-HUB_X,x+HUB_X,x-HUB_X), pos: [x,.35,24], speed: 35 };
      sample(t,s,g.map);
      g.off.set(g.map.off);
      const outer = side > 0 ? [1,0,1,0] : [0,1,0,1];
      const density = offset === 6.60 ? 1 : (5.11-3)/2.4;
      for (let tick=0; tick<10; tick++) {
        p.begin(s,.05,0,false);
        for (let i=0; i<4; i++) p.contact(i,true,0,0,offset>6);
        expect(g.marbles(null,35,0,.05)).toBeCloseTo(.47*density,5);
      }
      expect([...p.map.off]).toEqual(outer);
      expect([...p.dirt]).toEqual(outer);
      expect(g.balance).toBe(side);
      expect(p.body).toBeCloseTo(density*.5,5);
      for (let i=0; i<4; i++) expect(p.tread[i]).toBeCloseTo(outer[i] ? 0 : .49*density,5);
    }
  });

  it("accumulates by elapsed time on a steady split surface through hitches and pauses", () => {
    const x = 6.6;
    const s = { ...car(x+HUB_X,x-HUB_X,x+HUB_X,x-HUB_X), pos: [x,.35,24], speed: 35 };
    for (const intervals of [[.04], [.02, .08], [0, .1], [.25]]) {
      const p = new TirePickup(straight());
      const cycle = intervals.reduce((a,b) => a+b);
      for (let n = 0; n < Math.round(1/cycle); n++) for (const dt of intervals) {
        p.begin(s,dt,0,false);
        for (let i=0; i<4; i++) p.contact(i,true,0,0);
      }
      expect([...p.dirt]).toEqual([1,0,1,0]);
      for (let i=0; i<4; i++) expect(p.tread[i]).toBeCloseTo(i%2 ? .98 : 0,5);
    }
  });

  it("shares the fresh rubber speed gate while still picking up dirt on a slow or wet verge", () => {
    const t = straight(), p = new TirePickup(t), {g} = rig();
    const s = { ...car(5.54,3.86,5.54,3.86), pos: [4.7,.35,24], speed: 22 };
    for (const speed of [22,26.5,26.51]) {
      s.speed = speed;
      sample(t,s,g.map);
      p.begin(s,.05,0,false);
      expect(p.contact(0,true,0,0)).toBe(speed > 26.5 ? 1 : 0);
      expect(g.marbles(null,speed,0,.05)).toBeCloseTo(speed > 26.5 ? .47 : 0,5);
    }
    s.wheels[0].pos[0] = 6.9;
    s.speed = 9;
    p.begin(s,.05,.8,false);
    expect(p.contact(0,true,0,0)).toBe(0);
    expect(p.dirt[0]).toBeGreaterThan(0);
    const dirty = p.dirt[0];
    p.begin(s,.05,.8,false);
    p.contact(0,false,0,0);
    expect(p.dirt[0]).toBe(dirty);
    p.begin(s,.05,.8,true);
    p.contact(0,true,0,2,true);
    expect(p.dirt[0]).toBeLessThan(dirty);
    p.reset();
    expect([...p.dirt]).toEqual([0,0,0,0]);
  });

  it("prefers measured surfaces without a track and keeps cobbles clear of soil", () => {
    const p = new TirePickup();
    p.begin({speed: 15},.05,0,false);
    for (const [i,surface] of [null,0,1,2].entries()) p.contact(i,true,0,surface,true);
    expect([...p.soil]).toEqual([1,0,0,1]);
    expect([...p.tread]).toEqual([0,0,0,0]);
    const street = new TirePickup(straight(), {paveAt: () => -.5});
    street.begin({ ...car(6.8,0,0,0),speed: 35 },.05,0,false);
    street.contact(0,true,0,2,true);
    expect(street.dirt[0]).toBe(0);
    expect(street.tread[0]).toBe(0);
  });
});

const param = () => ({ value: 0, setTargetAtTime(x) { this.value = x; } });
const node = () => ({ connect(n) { return n; }, disconnect() {}, stop: vi.fn(),
  playbackRate: param(), gain: param(), pan: param(), frequency: param(), Q: param() });

function rig({ sampleRate = 48000, compact = false, runoff = {}, broken } = {}) {
  const a = new EngineAudio(), g = a.surfaces;
  const starts = [], playback = [], banks = [], state = { tick: 1000, wheels: wheels() };
  const ctx = {
    currentTime: 1, state: "running", sampleRate,
    createGain: node, createBiquadFilter: node, createStereoPanner: node,
    createBufferSource: () => ({ ...node(), start(t, offset, duration) {
      const [id, [start,count]] = Object.entries(SURFACES[this.buffer.key].clips)
        .find(([, [lo,n]]) => offset >= lo/48000 && offset < (lo+n)/48000);
      if (this.loop) {
        expect(this.loopStart).toBeCloseTo(start/48000);
        expect(this.loopEnd).toBeCloseTo((start+count)/48000);
      } else expect(offset+duration).toBeCloseTo((start+count)/48000);
      starts.push(id);
      playback.push({ id, t, offset });
    } }),
    decodeAudioData: async ({ key }) => ({ key, numberOfChannels: 2,
      duration: SURFACES[key].frames/48000, length: Math.round(sampleRate*SURFACES[key].frames/48000) }),
  };
  Object.assign(a, { ctx, _built: true, still: false, channels: { road: node() }, _lastCam: "cockpit" });
  a._cornerLoads.fill(1);
  g.world(straight(), runoff, [0,1]);
  g.options = { compact, get: async url => {
    const key = url.match(/^\/surfaces\/(\w+)\.mp3$/)[1];
    banks.push(key);
    return { ok: key !== broken, arrayBuffer: async () => ({ key, byteLength: SURFACES[key].bytes }) };
  } };
  const frame = ({ speed = 32, wet = 0, dt = 8, pitch = 1, order, rotors } = {}) => {
    state.tick += dt;
    ctx.currentTime += .02;
    g.update(state,order,rotors,speed,wet,pitch,ctx.currentTime);
  };
  const warm = async (wet = 0) => {
    a.trackside.unlocked = true;
    for (let i = 0; i <= Object.keys(SURFACES).length; i++) {
      g.warm(ctx.currentTime += .4, wet);
      await Promise.all([...g.banks.jobs.values()].map(j => j.result));
    }
  };
  return { a, g, state, ctx, starts, playback, banks, frame, warm };
}

describe("recorded rolling and impacts", () => {
  it("follows the loaded tyre, sheds over distance and clears the pickup on a seek", () => {
    const {a,g} = rig();
    const order = [1,0,3,2];
    g.map.rubber[1] = 1;
    const left = g.marbles(order,30,0,.02);
    expect(left).toBeGreaterThan(.35);
    expect(g.balance).toBe(-1);
    g.map.rubber[1] = 0;
    for (let i=0; i<20; i++) g.marbles(order,30,0,.02);
    expect(g.pickup[0]).toBeLessThan(left*.22);
    g.map.rubber[2] = 1;
    a._cornerLoads[0] = 0;
    expect(g.marbles(order,30,1,.02)).toBeLessThan(left*.4);
    expect(g.balance).toBe(1);
    g.clear();
    expect(g.balance).toBe(0);
    expect([...g.pickup]).toEqual([0,0,0,0]);
  });
  it("ships only catalogued banks with complete 48 kHz slices and guarded loops", () => {
    const root = new URL("../public/surfaces/", import.meta.url);
    expect(readdirSync(root).sort()).toEqual(Object.keys(SURFACES).map(key => key+".mp3").sort());
    for (const [key, { bytes, clips, frames }] of Object.entries(SURFACES)) {
      expect(readFileSync(new URL(key+".mp3",root))).toHaveLength(bytes);
      for (const [id, [lo, count]] of Object.entries(clips)) {
        expect(lo+count).toBeLessThanOrEqual(frames);
        if (id.startsWith("l_")) expect([lo,frames-lo-count]).toEqual([2400,2400]);
      }
    }
  });

  it("waits for unlock, loads only the circuit's sounds and respects the mixer", async () => {
    const { a, g, starts, banks, frame, warm } = rig({ runoff: { biome: "moab" } });
    g.off[1] = 1;
    frame();
    expect(banks).toEqual([]);
    await warm();
    expect(banks).toEqual(["edge","sand","gravel","kerb","asphalt"]);
    frame();
    const voice = g.wheels[1].solid;
    expect(starts).toEqual(["l_sand_a"]);
    expect(voice.pan.pan.value).toBeGreaterThan(.75);
    expect(g.soil[1]).toBeLessThan(1);
    a.setMix({ road: 0 });
    expect(voice.on).toBe(false);
    expect(g.banks).toBeNull();
    expect([...g.soil]).toEqual([1,1]);
    frame();
    expect(starts).toHaveLength(1);
  });

  it.each([[44100,false],[48000,false],[96000,false],[48000,true],[96000,true]])(
    "never churns decoded banks at %i Hz, compact %s", async (sampleRate,compact) => {
      const {g,warm,banks} = rig({sampleRate,compact});
      await warm(1);
      await warm(0);
      expect(g.banks.bytes).toBeLessThanOrEqual((compact ? 12 : 20)*1024*1024);
      expect(g.banks.evictions).toBe(0);
      expect(g.banks.failures).toBe(0);
      expect(banks).toEqual([...new Set(banks)]);
      if (!compact && sampleRate <= 48000) expect(banks).toContain("mud");
    });

  it("varies dry contact with speed and load, leaving the grip and grass attacks clear", async () => {
    const {a,g,warm,state,frame,starts,playback} = rig();
    await warm();
    for (const w of state.wheels) w.pos = [0,.35,24];
    frame({ speed:0 });
    g.map.station = 0;
    frame({ speed:0, rotors:{tick:state.tick+8,omega:[160,160,160,160]} });
    expect(starts).toEqual([]);
    frame({speed:14});
    expect(starts).toEqual(Array(4).fill("l_roadmid_b"));
    expect(new Set(playback.map(x=>x.offset)).size).toBe(4);
    const v = g.wheels[0].solid, gain = v.level.gain, rate = v.source.playbackRate.value;
    frame();
    expect(v.source.playbackRate.value).toBeGreaterThan(rate);
    const rolling = gain.value;
    a._cornerLoads[0] = .25;
    frame();
    expect(gain.value).toBeCloseTo(rolling/2);
    a._cornerLoads[0] = 1;
    frame({order:[1,0,3,2],rotors:{tick:state.tick+8,omega:[92,0,92,92]}});
    expect(gain.value).toBe(0);
    expect(g.wheels[1].solid.level.gain.value).toBeGreaterThan(0);
    for (const cue of [a._cornerBite,a._cornerPreLocks,a._cornerLocks,a._cornerSlips]) {
      cue[3] = 1.2;
      frame();
      expect(gain.value).toBe(0);
      cue[3] = 0;
    }
    frame();
    expect(gain.value).toBeCloseTo(rolling);
    expect(starts).toHaveLength(4);
    expect([...g.soil]).toEqual([1,1]);
    g.off[3] = 1;
    frame();
    expect(gain.value).toBeLessThan(rolling*.25);
    expect(starts.slice(4)).toEqual(["l_grass_b","s_sod_1"]);
    a._cornerLoads[0] = 0;
    frame();
    expect(gain.value).toBe(0);
  });

  it("gives the optional dry slot to water without sacrificing a required bank", async () => {
    const {g,warm,state,frame,banks} = rig();
    await warm();
    state.wheels[0].pos = [0,.35,24];
    frame();
    expect(g.wheels[0].solid).toBeNull();
    g.map.station = 0;
    frame();
    const dry = g.wheels[0].solid;
    expect(dry.id).toBe("l_roadmid_b");
    frame({wet:1});
    expect(dry.on).toBe(false);
    await warm(1);
    await warm(0);
    expect([...g.banks.cache.keys()].sort()).toEqual(["edge","grass","gravel","kerb","mud","wet"]);
    expect(banks).toHaveLength(7);
    expect(g.banks.evictions).toBe(1);
    expect(g.banks.bytes).toBeLessThanOrEqual(20*1024*1024);
  });

  it("keeps mapped dry asphalt silent if the bank was denied", async () => {
    const {g,warm,state,frame,starts} = rig({broken:"asphalt"});
    await warm();
    state.wheels[0].pos = [0,.35,24];
    g.map.station = 0;
    frame();
    expect(starts).toEqual([]);
    expect([...g.soil]).toEqual([1,1]);
  });

  it("leaves the procedural voices on if a recording is unavailable", async () => {
    const { g, warm, starts, frame } = rig({broken:"grass"});
    await warm();
    g.off[0] = 1;
    frame();
    expect(starts).toEqual([]);
    expect(g.banks.failures).toBe(1);
    expect([...g.soil]).toEqual([1,1]);
    expect([...g.spray]).toEqual([1,1]);
  });

  it("keeps an unrecorded rear patch in the mix beside a recorded front one", async () => {
    const {a,g,warm,frame} = rig({broken:"gravel"});
    await warm(1);
    g.off[0] = g.off[2] = g.grit[2] = 1;
    frame({wet:1});
    expect(g.wheels[0].solid.id).toBe("l_grass_b");
    expect(g.wheels[2].solid).toBeNull();
    expect(g.soil[0]).toBeCloseTo(.72);
    expect(g.spray[0]).toBeCloseTo(.74);
    a._cornerLoads[0] = a._cornerLoads[2] = 0;
    frame({wet:1});
    expect(g.spray[0]).toBe(0);
    expect(g.spray[1]).toBeCloseTo(.48);
  });

  it("needs more than a brush of grass for a sod hit and never catches up deferred hits", async () => {
    const {a,g,warm,frame,starts} = rig();
    await warm();
    frame();
    for (const x of [.05,.14,.22,.14,.10]) {
      g.off[2] = x;
      frame();
    }
    expect(starts).toEqual(["l_grass_b"]);
    for (const x of [.37,.27,.33,.26,.24,.45,.21,.34,.40]) {
      g.off[2] = x;
      frame();
    }
    expect(starts).toEqual(["l_grass_b","s_sod_1"]);
    a.still = true;
    g.sync();
    expect(g.shots).toHaveLength(0);
    a.still = false;
    frame();
    expect(starts).toEqual(["l_grass_b","s_sod_1","l_grass_b"]);
  });

  it("uses paving in town and closes live buffers when changing circuits", async () => {
    const {g,warm,frame,banks} = rig({runoff:{paveAt:()=>-1}});
    await warm();
    expect(banks).toContain("paving");
    expect(banks).not.toContain("gravel");
    g.off[3] = g.paving[3] = 1;
    frame();
    const v = g.wheels[3].solid, bank = g.banks;
    expect(v.id).toBe("l_roadrough_b");
    g.world(straight(), {biome:"moab"}, [1]);
    expect(v.on).toBe(false);
    expect(bank.bytes).toBe(0);
    expect(g.map.desert).toBe(true);
  });

  it("changes rate and pressure without restarting, and yields to grip warnings, traffic and speech", async () => {
    const { a,g,frame,starts,state,warm } = rig();
    await warm();
    g.off[0] = g.off[2] = 1;
    frame({speed:17});
    const w = g.wheels[0], voice = w.solid, gain = voice.level.gain, pitch = voice.source.playbackRate;
    expect(voice.pan.pan.value).toBeLessThan(-.75);
    expect(g.wheels[2].solid.pan.pan.value).toBeLessThan(-.6);
    const low = pitch.value;
    frame({speed:38});
    expect(pitch.value).toBeGreaterThan(low);
    const rolling = pitch.value, level = gain.value;
    const rotors = { tick: state.tick+8, omega: [0,151,0,0] };
    frame({speed:38,order:[1,0,3,2],rotors});
    expect(pitch.value).toBeGreaterThan(rolling);
    frame({speed:38,order:[1,0,3,2],rotors});
    expect(pitch.value).toBeCloseTo(rolling);
    a._cornerLoads[0] = .25;
    frame({speed:38});
    expect(gain.value).toBeCloseTo(level*.5);
    a._cornerLoads[0] = 1;
    a._cornerBite[2] = .5;
    frame({speed:38});
    expect(gain.value).toBeLessThan(level*.5);
    a._cornerBite[2] = 0;
    a._nearRival = 9;
    a._radioDuckActive = true;
    frame({speed:38});
    expect(gain.value).toBeLessThan(level*.6);
    expect(starts).toEqual(["l_grass_b","l_grass_b"]);
    a._lastCam = "tv";
    frame();
    expect(Math.abs(voice.pan.pan.value)).toBeLessThan(.12);
    frame({speed:0});
    expect(voice.on).toBe(false);
  });

  it("matches the recorded pulse rate to tooth spacing and keeps the worklet in front at speed", async () => {
    const {a,g,warm,frame,starts} = rig();
    await warm();
    a._kerbHit[1] = 1;
    frame({speed:8});
    const v = g.wheels[1].solid;
    expect(v.source.playbackRate.value * 17.1).toBeCloseTo(8/.42);
    frame({speed:16,pitch:.75});
    expect(v.source.playbackRate.value * 17.1).toBeCloseTo(.75*16/.42);
    frame({speed:20});
    const at20 = v.level.gain.value;
    frame({speed:70});
    expect(v.level.gain.value).toBeLessThan(at20*.55);
    expect(starts).toEqual(["l_kerb_b"]);
  });

  it("keeps a lateral kerb hit separate from the rolling teeth, even in spray", async () => {
    const { a, g, warm, frame, starts } = rig();
    await warm(1);
    const pass = () => frame({ speed: 20, wet: 1, pitch: .75 });
    pass();
    const spray = g.wheels[1].water;
    a._kerbHit[1] = .9;
    a._ribHz[1] = 0;
    pass();
    expect(g.wheels[1].solid).toBeNull();
    expect(starts.filter(id => id.startsWith("s_kerbin_"))).toHaveLength(1);
    a._ribHz[1] = 21;
    pass();
    const voice = g.wheels[1].solid;
    expect(voice.source.playbackRate.value * 17.1).toBeCloseTo(.75 * 21);
    a._ribHz[1] = 36;
    pass();
    expect(g.wheels[1].solid).toBe(voice);
    expect(voice.source.playbackRate.value * 17.1).toBeCloseTo(.75 * 36);
    a._ribHz[1] = 4;
    pass();
    expect(g.wheels[1].solid).toBeNull();
    expect(g.wheels[1].water).toBe(spray);
    expect(starts.filter(id => id.startsWith("s_kerbin_"))).toHaveLength(1);
    expect(starts.filter(id => id === "l_kerb_b")).toHaveLength(1);
  });

  it("keeps the same wet voice across tiny changes of tread contact at the verge", async () => {
    const {g,warm,frame} = rig();
    await warm(1);
    frame({wet:1});
    const w = g.wheels[0], wet = w.water;
    expect(wet.id).toBe("l_rain_a");
    g.off[0] = .56;
    frame({wet:1});
    expect(w.water).toBe(wet);
    g.off[0] = .62;
    frame({wet:1});
    const mud = w.water;
    expect(wet.on).toBe(false);
    expect(mud.id).toBe("l_mud_b");
    for (const cover of [.53,.47,.51,.45]) {
      g.off[0] = cover;
      frame({wet:1});
      expect(w.water).toBe(mud);
    }
    g.off[0] = .38;
    frame({wet:1});
    expect(mud.on).toBe(false);
    expect(w.water.id).toBe("l_rain_a");
  });

  it.each([44100, 48000])("keeps rain, soil and later stone strikes independent of kerb loop starts at %d Hz", async sampleRate => {
    const run = async hz => {
      const { a, g, warm, frame, playback } = rig({ sampleRate });
      await warm(1);
      frame();
      for (let n = 0; n < 3; n++) {
        a._kerbHit[1] = .88;
        a._ribHz[1] = hz;
        frame();
        a._kerbHit[1] = 0;
        for (let j = 0; j < 10; j++) frame();
      }
      frame({ wet: 1 });
      g.off[1] = 1;
      frame({ wet: 1 });
      g.grit[1] = 1;
      a._cornerDComps[1] = .8;
      for (let j = 0; j < 240; j++) frame({ speed: 40 });
      const rolls = playback.filter(v => v.id === "l_kerb_b");
      expect(new Set(rolls.map(v => v.offset)).size).toBe(hz ? 3 : 0);
      expect(playback.some(v => v.id === "l_rain_a")).toBe(true);
      expect(playback.some(v => v.id === "l_grass_b")).toBe(true);
      expect(playback.filter(v => v.id.startsWith("s_gravelhit_")).length).toBeGreaterThan(2);
      return playback.filter(v => v.id !== "l_kerb_b");
    };
    expect(await run(24)).toEqual(await run(0));
  });

  it("plays a measured slow kerb entry at contact, without another thud as speed rises", async () => {
    const { a, g, warm, frame, starts } = rig();
    await warm(1);
    frame({ speed: 4.1, wet: 1 });
    a._kerbHit[3] = .044;
    a._ribHz[3] = 6;
    g.kerb[3] = 1;
    a._cornerLoads[3] = 1.28;
    frame({ speed: 4.15, wet: 1 });
    const hits = () => starts.filter(id => id.startsWith("s_kerbin_"));
    expect(hits()).toHaveLength(1);
    a._kerbHit[3] = .065;
    for (let j = 0; j < 15; ++j) frame({ speed: 4.5, wet: 1 });
    expect(hits()).toHaveLength(1);
    expect(g.wheels[3].solid).toBeNull();
    expect(g.wheels[3].water.id).toBe("l_rain_a");
    // Accelerating after a seek on the strip is not a fresh crossing.
    a._kerbHit[3] = 0;
    frame({ dt: -400, speed: 0 });
    a._kerbHit[3] = .7;
    frame({ speed: 12 });
    expect(hits()).toHaveLength(1);
  });

  it("hears the loaded edge after one light frame, without inventing a landing or repeated knocks", async () => {
    const { a, g, warm, frame, starts } = rig();
    await warm();
    frame({ speed: 9.5 });
    const bounce = frames => {
      a._cornerLoads[0] = 0;
      a._kerbHit[0] = 0;
      g.kerb[0] = 0;
      for (let i = 0; i < frames; i++) frame({ speed: 9.8 });
      a._cornerLoads[0] = 1.35;
      a._kerbHit[0] = .575;
      a._ribHz[0] = 10;
      g.kerb[0] = 1;
      frame({ speed: 9.9 });
    };
    for (let i = 0; i < 15; ++i) bounce(1);
    const knocks = () => starts.filter(id => id.startsWith("s_"));
    expect(knocks()).toEqual(["s_kerbin_1"]);
    bounce(9);
    expect(knocks()).toEqual(["s_kerbin_1","s_bump_1"]);
    frame({ dt: -300 });
    bounce(1);
    expect(knocks()).toHaveLength(2);
  });

  it("keeps the playhead across a rib while muting airborne contact, and lands only after sustained lift", async () => {
    const {a,g,warm,frame,starts} = rig();
    await warm();
    a._kerbHit[1] = .9;
    frame();
    const v = g.wheels[1].solid;
    for (let i=0; i<20; ++i) {
      a._cornerLoads[1] = 0;
      frame();
      expect(v.level.gain.value).toBe(0);
      a._cornerLoads[1] = 1;
      frame();
      expect(v.level.gain.value).toBeGreaterThan(0);
    }
    expect(starts).toEqual(["l_kerb_b"]);
    a._cornerLoads[1] = 0;
    for (let i=0; i<7; ++i) frame();
    expect(v.on).toBe(false);
    a._cornerLoads[1] = 1;
    a._kerbHit[1] = 0;
    frame();
    expect(starts).toEqual(["l_kerb_b","s_bump_1"]);
  });

  it("does not play a landing after a seek into midair or carry a stale sound across a pause", async () => {
    const { a,g,ctx,warm,frame,starts } = rig();
    await warm();
    g.off[2] = 1;
    frame();
    const v = g.wheels[2].solid;
    g.watch(ctx.currentTime+.21);
    expect(v.on).toBe(false);
    g.off[2] = 0;
    a._cornerLoads[2] = 0;
    frame({dt:-500});
    for(let i=0; i<8; i++) frame();
    a._cornerLoads[2] = 1;
    frame();
    expect(starts).toEqual(["l_grass_b"]);
  });

  it("varies the gravel hits without chatter at the border, suppressing kerb and soil overlap", async () => {
    const { a,g,warm,frame,starts } = rig();
    await warm();
    frame();
    g.off[2] = 1;
    g.grit[2] = .8;
    frame();
    for(let i=0; i<22; i++) {
      g.grit[2] = i%2 ? .5 : .58;
      frame();
    }
    expect(starts).toEqual(["l_gravel_a","s_gravelhit_1"]);
    a._kerbHit[2] = .88;
    frame();
    expect(g.wheels[2].solid.id).toBe("l_kerb_b");
    for(let i=0; i<8; i++) frame();
    a._kerbHit[2] = 0;
    g.grit[2] = 1;
    frame();
    expect(starts.filter(id=>id.startsWith("s_gravel"))).toEqual(["s_gravelhit_1","s_gravelhit_3"]);
  });

  it("gives the rear tyre a wet wake instead of repeating the front splash", async () => {
    const { g,warm,frame,starts } = rig();
    await warm(1);
    for (let j=0; j<2; j++) {
      const profile = [0,.31,.71,.96,.84,.58,.39,.25,0];
      for (let i=0; i<30; i++) {
        g.pool[0] = profile[i] ?? 0;
        g.pool[2] = profile[i-4] ?? 0;
        frame({wet:1});
      }
    }
    expect(starts.filter(id=>id.startsWith("pool_"))).toEqual(["pool_1","pool_2"]);
    expect(g.wheels[2].water.on).toBe(true);
    g.off[1] = 1;
    frame({wet:1});
    expect(g.wheels[1].water.id).toBe("l_mud_b");
    frame();
    expect(g.wheels.every(w=>!w.water)).toBe(true);
  });

  it("leaves the tyre worklet output identical when trimming only procedural ground and spray", () => {
    const render = trim => {
      const b = Array.from({ length: 4 }, () => new Float32Array(7200));
      const p = { speed: [32], wetness: [1], slipFL: [.8], loadFL: [1], biteFL: [.4], surfFL: [2],
        surfFR: [0], surfRL: [0], surfRR: [0], soilL: [trim], sprayL: [trim] };
      new TiresRoadSynth(48000).render(...b,p);
      return b;
    };
    const raw = render(1), reduced = render(.2);
    expect(raw[0].some(v=>Math.abs(v)>.01)).toBe(true);
    for(let i=0; i<2; i++) expect(reduced[i].every((v,j)=>v===raw[i][j])).toBe(true);
    const power = b => b.reduce((s,x)=>s+x*x,0);
    expect(power(reduced[2])).toBeLessThan(power(raw[2])*.8);
  });
});
