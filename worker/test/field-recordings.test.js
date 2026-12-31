import { describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { finishReaction, lapReaction, LeaderStands } from "../public/js/crowd-react.js";
import { keepSolemn } from "../public/js/aftermath-audio.js";
import { FIELD } from "../public/js/field-catalog.js";
import { EngineAudio } from "../public/js/audio.js";
import { CAR_FIELDS } from "../public/js/rival-loops.js";
import { SoundBarriers } from "../public/js/field-sound.js";
import { HeldValue, leadChange } from "../public/js/crowd-react.js";

const centre = { x: 0, y: 0, z: 0 };
const stand = x => ({ x, y: 1, z: 0, rx: 0, rz: 1, fx: Math.sign(x), fz: 0, halfL: 22, depth: 8 });
const zones = { stands: [stand(19)], fans: [{ x: -90, y: 2, z: 0 }] };
const posts = [{ p: [-14, 2, 3] }];
const param = () => ({ value: 1, setTargetAtTime(v) { this.value = v; } });
const node = () => ({ connect(to) { return to; }, disconnect() {}, gain: param(), frequency: param(), Q: param(), pan: param() });
function rival(x, z = -4, vx = 50, id = "car") {
  const dist = Math.hypot(x, z);
  return { x, y: .7, z, id, dist, rpm: 6600, throttle: .87, brake: 0, speed: 60,
    pan: x / dist, doppler: 343 / (343 + vx * x / dist) };
}

function stage({ rate = 48000, compact = false, mono = false, race = true, full = true, get = null } = {}) {
  const fetched = [], played = [];
  const ctx = {
    state: "running", currentTime: 1, sampleRate: rate,
    createGain: node, createBiquadFilter: node,
    createStereoPanner: mono ? undefined : node,
    createBufferSource: () => ({ ...node(), playbackRate: param(), start: vi.fn(), stop: vi.fn() }),
    decodeAudioData: async ({ key }) => ({
      key, numberOfChannels: 2, duration: FIELD[key].frames / 48000, length: Math.round(FIELD[key].frames * rate / 48000),
    }),
  };
  const a = new EngineAudio();
  Object.assign(a, { ctx, _built: true, still: false, channels: { crowd: node() }, crowdBus: node(),
    rivalOut: node(), standInBranch: { on: false }, scene: race ? "grid" : "drive" });
  a._field.ready = true;
  const listen = (x = 0, z = 0) => a.setListenerPose(x, 1, z, 0, 0, -1);
  listen();
  a.setCrowdZones(zones, posts);
  const f = a.trackside;
  f.full = full; f.race = race;
  // The simulated decoder reports the actual resampled allocation.
  const sampleRate = Math.min(rate, compact ? 32000 : 44100);
  const decoder = {
    sampleRate,
    decodeAudioData: async ({ key }) => ({
      key, sampleRate, numberOfChannels: 2, duration: FIELD[key].frames / 48000,
      length: Math.round(FIELD[key].frames * sampleRate / 48000),
    }),
  };
  f.options = { compact, decoder, get: get ?? (async url => {
    const key = url.match(/^\/field\/(\w+)\.mp3$/)[1];
    fetched.push(key);
    return { ok: true, arrayBuffer: async () => ({ key, byteLength: FIELD[key].bytes }) };
  }) };
  const play = f.play.bind(f);
  f.play = (clip, car, opts) => {
    const v = play(clip, car, opts);
    played.push(v);
    return v;
  };
  function frame(cars = null, dt = .02, camera = "chase") {
    ctx.currentTime += dt;
    a.updateRivals(cars, camera);
  }
  async function warm(cars = null) {
    f.unlocked = true;
    frame(cars, .4);
    if (f.banks) await Promise.all(Array.from(f.banks.jobs.values(), job => job.result));
  }
  function fly(wet = false, extra = {}, z = -4) {
    a._wet = wet ? .9 : 0;
    for (let x = -24; x <= 24; x++) frame([{ ...rival(x, z), ...extra }]);
  }
  const words = () => played.filter(v => v.words && v.on);
  return { a, f, ctx, played, words, frame, fly, warm, listen, fetched };
}

describe("field bank coverage", () => {
  it("greets the leader once per section and allows distinct sections on the victory lap", () => {
    const stands = new LeaderStands();
    expect(stands.visit(-1, 1, 10, 2, false)).toBe(false);
    expect(stands.visit(8, .64, 10, 2, false)).toBe(false);
    expect(stands.visit(8, .68, 10, 2, false)).toBe(true);
    expect(stands.visit(9, .9, 12, 2, false)).toBe(false);
    expect(stands.visit(8, .9, 21, 2, false)).toBe(false);
    expect(stands.visit(9, .9, 22, 2, false)).toBe(false);
    expect(stands.visit(12, .8, 23, 2, false)).toBe(true);
    expect(stands.visit(8, .9, 90, 3, false)).toBe(true);
    stands.flag(175);
    expect(stands.visit(8, .9, 176, 3, true)).toBe(false);
    expect(stands.visit(9, .9, 181.1, 3, true)).toBe(true);
    expect(stands.visit(10, .9, 184, 3, true)).toBe(false);
    expect(stands.visit(11, .9, 185.7, 3, true)).toBe(true);
    stands.reset();
    expect(stands.visit(8, .9, 10, 1, false)).toBe(true);
  });

  it("stops a celebration at a serious incident without erasing panic or hush", async () => {
    const { a, f, warm, played } = stage();
    a.scene = "drive";
    await warm();
    finishReaction(a, centre, 1);
    const win = played.find(v => v.id === "s_ovation_win");
    expect(win?.on).toBe(true);
    expect(a._crowdHornTimer).toBeGreaterThan(0);
    a.crowdIncident(3, centre);
    expect(win.on).toBe(false);
    a.stopCelebration();
    expect(a._crowdPanic).toBeGreaterThan(0);
    expect(a._crowdMood.hushTo).toBeGreaterThan(0);
    expect(a._crowdChant + a._crowdHornLevel + a._crowdVisual + a._crowdBurstApplause + a._crowdBurst).toBe(0);
    f.event("victory", centre);
    expect(played.filter(v => v.id === "s_ovation_win")).toHaveLength(1);
  });

  it.each([44100, 48000, 88200, 96000])("reserves the win after a fast last sector at %i Hz", async rate => {
    for (const compact of [true, false]) {
      const { f, a, warm, frame, played, fetched } = stage({ compact, rate });
      await warm([rival(3)]);
      a.scene = "drive";
      await warm();
      f.event("sector", centre, .9);
      expect(played.some(v => v.id.startsWith("s_ovation_"))).toBe(true);
      frame(null, .4);
      finishReaction(a, centre, 1);
      const wins = () => played.filter(v => v.id === "s_ovation_win");
      expect(wins()).toHaveLength(1);
      expect(wins()[0].source.start.mock.calls[0][2]).toBeGreaterThan(5.9);
      expect(fetched.filter(k => k === "ovation")).toHaveLength(1);
      expect(f.banks.bytes).toBeLessThan((compact ? 15 : 24) * 1048576);
      expect(f.banks.evictions + f.banks.failures).toBe(0);
      finishReaction(a, centre, 1);
      expect(wins()).toHaveLength(1);
      a.scene = "results";
      f.sync();
      expect(wins()[0].on).toBe(true);
      finishReaction(a, centre, 1);
      expect(wins()).toHaveLength(1);
      a.muted = true;
      f.sync();
      expect(wins()[0].on).toBe(false);
    }
  });

  it("keeps a cheering section wide, leaves individual speech local, and disconnects both", async () => {
    const { f, a, warm, played, frame } = stage();
    a.scene = "drive";
    await warm();
    f.event("flag", centre);
    finishReaction(a, centre, 1);
    const win = played.find(v => v.id === "s_ovation_win");
    const pa = played.find(v => v.words);
    expect(win.level.channelCount).toBe(2);
    expect(pa.level.channelCount).toBe(1);
    for (const shot of [win, pa]) {
      shot.source.onended();
      expect(shot.on).toBe(false);
    }
    frame(null, 6.1);
    f.event("salute", centre);
    const salute = played.at(-1);
    expect(salute.id).toMatch(/^s_cheer/);
    expect(salute.level.channelCount).toBe(2);
    salute.source.onended();
  });

  it("limits the winner to the race, the spectators and the instant of the flag", async () => {
    const { a, f, warm, listen, frame, played } = stage();
    await warm();
    a.scene = "drive";
    await warm();
    finishReaction(a, centre, 3);
    listen(600);
    finishReaction(a, centre, 1);
    listen();
    a._crowdMood.hush = .85;
    finishReaction(a, centre, 1);
    a._crowdMood.hush = 0;
    a.scene = "replay";
    finishReaction(a, centre, 1);
    a.scene = "drive";
    expect(played.some(v => v.id === "s_ovation_win")).toBe(false);
    frame(null, 1);
    finishReaction(a, centre, 1);
    const win = played.find(v => v.id === "s_ovation_win");
    expect(win?.on).toBe(true);
    f.event("panic", centre);
    expect(win.on).toBe(false);
    frame(null, 10);
    f.race = false;
    finishReaction(a, centre, 1);
    expect(played.filter(v => v.id === "s_ovation_win")).toHaveLength(1);
  });

  it("plays every packaged ID through a live event or a sampled motion path, within the decode budget", async () => {
    const { a, f, frame, fly, listen, played, warm, fetched } = stage();
    await warm();
    expect(fetched[0]).toBe("launch");
    expect(fetched).not.toContain("spray");
    a.scene = "drive"; a._wet = .8;
    await warm([rival(-30)]);
    expect(new Set(fetched)).toEqual(new Set(Object.keys(FIELD)));
    const dir = new URL("../public/field/", import.meta.url);
    expect(readdirSync(dir).sort()).toEqual(Object.keys(FIELD).map(key => key + ".mp3").sort());
    const ids = new Set();
    for (const [key, bank] of Object.entries(FIELD)) {
      expect(readFileSync(new URL(key + ".mp3", dir)).byteLength).toBe(bank.bytes);
      let last = 0;
      for (const [id, [start, count]] of Object.entries(bank.clips)) {
        expect(start).toBeGreaterThanOrEqual(last);
        last = start + count;
        expect(f.banks.clip(id)?.duration).toBe(count / 48000);
        ids.add(id);
      }
      expect(last).toBeLessThanOrEqual(bank.frames);
    }
    expect(f.banks.bytes).toBeLessThan(24 * 1024 * 1024);
    expect(f.banks.evictions).toBe(0);
    for (const kind of "start start lead last flag quick contact overtake dismay dismay gasp gasp gasp ooh ooh panic evacuate relief relief unharmed yellow pb pb record victory".split(" ")) {
      frame(null, 36);
      f.event(kind, centre, .7);
    }
    listen(-90); frame();
    listen(); frame();
    frame([{ ...rival(4), rpm: 4500 }], .5);
    frame([{ ...rival(4), throttle: 0 }], .5);
    for (const wet of [false, true, false, true]) { frame(null, 2); fly(wet); }
    expect(new Set(played.map(v => v.id))).toEqual(ids);
    for (const v of played) {
      const [t, start, length] = v.source.start.mock.calls[0];
      const cut = f.banks.clip(v.id);
      expect(t).toBeGreaterThan(0);
      expect(start).toBeGreaterThanOrEqual(cut.offset);
      if (v.source.loop) expect(v.source.loopEnd - v.source.loopStart).toBeCloseTo(cut.duration, 6);
      else expect(start + length).toBeCloseTo(cut.offset + cut.duration, 6);
    }
  });

  it("holds optional solo ambience until after launch, then spaces the downloads and keeps the warm banks", async () => {
    const { a, f, frame, fetched, warm } = stage({ race: false });
    a.scene = "grid";
    await warm();
    frame(null, 4);
    expect(fetched).toEqual([]);
    a.scene = "drive";
    await warm();
    await warm();
    expect(fetched).toEqual([]);
    await warm();
    expect(fetched).toContain("turnstiles");
    expect(fetched).not.toContain("support");
    for (let i = 0; i < 6; i++) await warm();
    const before = fetched.slice();
    expect(before).toEqual(expect.arrayContaining(["turnstiles", "react", "applause", "support"]));
    expect(before).not.toContain("launch");
    expect(f.banks.peek("support")).toBeTruthy();
    a.scene = "grid";
    await warm();
    a.scene = "drive";
    await warm();
    expect(fetched).toEqual(before);
    expect(f.banks.peek("support")).toBeTruthy();
  });

  it("lets nearby cars and race starts bypass the solo gate", async () => {
    const { a, f, warm, fetched } = stage({ race: false });
    a.scene = "grid";
    await warm();
    expect(fetched).toEqual([]);
    await warm([rival(-30)]);
    expect(fetched).toContain("power");
    f.race = true;
    await warm();
    expect(fetched).toContain("launch");
  });

  it("waits for interaction, a running scene and a relevant listener, and does not prefetch racing or speech for a text-only practice", async () => {
    const { a, f, ctx, listen, frame, warm, fetched } = stage({ full: false, race: false });
    frame(); expect(fetched).toEqual([]);
    f.unlocked = true;
    a.scene = "menu"; frame();
    a.scene = "drive"; a.muted = true; frame();
    a.muted = false; ctx.state = "suspended"; frame();
    ctx.state = "running"; listen(650); await warm();
    expect(fetched).toEqual([]);
    listen(); await warm();
    expect(fetched.sort()).toEqual(["applause", "react", "turnstiles"]);
    a.setMix({ master: 0 }); frame();
    expect(f.banks).toBeNull();
  });

  it("keeps a bounded cache on low-memory or high-sample-rate devices", async () => {
    for (const rate of [44100, 48000, 96000]) {
      const { a, f, fetched, warm, frame } = stage({ compact: true, rate });
      for (let k = 0; k < 12; k++) {
        a._wet = k % 2;
        await warm([rival(3), rival(-5, -4, 0, "second")]);
      }
      frame([rival(3), rival(-5, -4, 0, "second")]);
      expect(f.banks.bytes).toBeLessThan(15 * 1024 * 1024);
      expect(f.banks.evictions + f.banks.failures).toBe(0);
      expect(f.rivals.cars.filter(c => c.motor)).toHaveLength(1);
      expect(new Set(fetched).size).toBe(fetched.length);
    }
  });

  it("never replays a cold call after decode, and cancels a disabled in-flight voice", async () => {
    let finish;
    const slow = ({ signal }) => new Promise(resolve => {
      finish = () => resolve({ ok: true, arrayBuffer: async () => ({ key: "launch", byteLength: FIELD.launch.bytes }) });
      signal.addEventListener("abort", finish);
    });
    const { f, played, frame } = stage({ get: (url, init) => url.includes("launch") ? slow(init) : Promise.resolve({ ok: false }) });
    f.unlocked = true; frame();
    const b = f.banks;
    f.event("start", centre);
    finish(); await b.warm("launch");
    expect(played).toHaveLength(0);
    f.event("start", centre);
    expect(played).toHaveLength(1);
    const stop = stage({ get: (_, init) => slow(init) });
    stop.f.unlocked = true; stop.frame();
    const pending = stop.f.banks.warm("launch");
    stop.f.full = false; stop.f.sync();
    expect(await pending).toBeNull();
    expect(stop.played).toHaveLength(0);
    stop.f.banks.close();
  });
});

describe("trackside positions and priority", () => {
  it("ties each finish to a real crossing and remains quiet on deleted laps", async () => {
    const rival = { lapTicks: 200 };
    for (const invalid of [[rival, 1, null], [null, null, rival], [null, null, null]])
      expect(lapReaction(false, 199, ...invalid, true)).toBeNull();
    expect(lapReaction(true, 199, rival, 1, null, true)).toBe("record");
    expect(lapReaction(true, 199, rival, 2, null, false)).toBe("beat_ghost");
    expect(lapReaction(true, 199, null, null, rival, false)).toBe("beat_ghost");
    expect(lapReaction(true, 200, rival, 1, null, true)).toBe("pb");
    expect(lapReaction(true, 201, rival, 1, null, false)).toBe("finish");
    for (const place of [1, 2, 5]) {
      const { a, played, warm } = stage();
      await warm();
      finishReaction(a, centre, 0);
      expect(played).toHaveLength(0);
      finishReaction(a, centre, place);
      expect(played[0].id).toMatch(place === 2 ? /^s_cheer/ : /^s_ovation/);
      expect(played[0].x).toBeGreaterThan(10);
    }
  });

  it("keeps fan remarks local to a microphone that can hear the sentence", async () => {
    const { f, warm, frame, words } = stage();
    await warm();
    for (const speed of [62, 72]) {
      f.listenerVelocity = { x: 0, y: 0, z: speed };
      f.event("quick", centre);
      expect(words()).toHaveLength(0);
    }
    f.listenerVelocity = { ...centre };
    frame(null, .02, "tv");
    f.event("quick", centre);
    expect(words()[0].id).toBe("v_fan_west_speed");
    for (let i = 0; i < 140; i++) frame(null, .02, "tv");
    expect(words()[0].on).toBe(true);
  });

  it("keeps the intercom clear through idle and suppresses announcements about a stopped race", async () => {
    const { a, f, warm, words } = stage();
    await warm();
    a.setRadioDuck(true);
    a._activeRadioVoiceSrc = node();
    a.resetMotion(false, true);
    expect(a._radioDuckActive).toBe(true);
    f.event("evacuate", centre);
    expect(words()).toHaveLength(0);
    a.stopRadioVoice();
    a.setRadioDuck(false);
    const after = { out: { solemn: true } };
    keepSolemn(after, { audio: a });
    for (const kind of ["start", "flag", "quick", "change", "last", "unharmed"])
      f.event(kind, centre);
    expect(words()).toHaveLength(0);
    f.event("evacuate", centre);
    expect(words()[0].id).toBe("v_marshal_back");
  });

  it("uses the correct stand, the nearest marshal and the event position, including a section on the other side", async () => {
    const { a, f, frame, played, warm, words } = stage();
    await warm();
    const nearestMarshal = vi.fn((_x, _z, _r, out) => { Object.assign(out, { x: 4, y: 1.6, z: -1 }); return true; });
    a.setCrowdZones({ stands: [stand(19), stand(-22)] }, posts, { nearestMarshal });
    a.triggerCrowdCheer("overtake", 1.1, 0, centre);
    const cheer = played.filter(v => v.id.startsWith("s_cheer"));
    expect(cheer).toHaveLength(2);
    expect(cheer[0].id).not.toBe(cheer[1].id);
    expect(cheer[0].pan.pan.value * cheer[1].pan.pan.value).toBeLessThan(0);
    expect(cheer[1].source.start.mock.calls[0][0]).toBeGreaterThan(cheer[0].source.start.mock.calls[0][0]);
    expect(words()[0].id).toBe("v_fan_east_go");
    frame(null, .8); f.event("overtake", centre);
    expect(f.shots.filter(v => !v.words)).toHaveLength(2);
    expect(f.shots.find(v => !v.words).id).not.toBe(cheer[0].id);
    f.event("yellow", centre);
    expect(words()).toHaveLength(1);
    expect(words()[0]).toMatchObject({ x: 4, y: 1.6, z: -1, id: "v_marshal_flag" });
    expect(nearestMarshal).toHaveBeenCalled();
    frame(null, 36);
    const before = played.length;
    a.triggerCrowdCheer("dismay", 1, 0, { x: 230, y: 0, z: 0 });
    expect(played).toHaveLength(before);
    a.setCrowdZones(null);
    f.event("start", centre); f.event("yellow", centre);
    expect(played).toHaveLength(before);
  });

  it("holds the bed through a boundary between stands and changes only when the ambience changes", async () => {
    const { a, f, frame, warm, listen } = stage();
    await warm();
    a.setCrowdZones({ stands: [stand(-20), stand(20)], fans: [{ x: 42, y: 0, z: 0 }] });
    listen(-1); frame();
    const bed = f.bed, initial = bed.stand;
    expect(bed.id).toBe("l_hillside_a");
    for (let i = 0; i < 10; i++) { listen((i & 1) ? 1 : -1); frame(); }
    expect(f.bed.stand).toBe(initial);
    listen(12); frame();
    expect(f.bed.stand).not.toBe(initial);
    expect(f.bed).toBe(bed);
    listen(32); frame(); listen(40); frame();
    expect(bed.on).toBe(false);
    expect(f.bed.id).toBe("l_fencecrowd_a");
  });

  it("ends a celebration at the first serious impact even before the alarm stage", async () => {
    const { a, warm, words, played } = stage();
    await warm();
    a.triggerCrowdCheer("overtake", 1, 0, centre);
    const call = words()[0];
    a.crowdIncident(2, centre);
    expect(call.on).toBe(false);
    expect(words()).toHaveLength(0);
    expect(played.some(v => v.on && /s_(gasp|ooh|surprise)/.test(v.id))).toBe(true);
    expect(played.some(v => v.on && /s_cheer/.test(v.id))).toBe(false);
  });

  it("takes a flag from its moving marshal and a warning from the responder, leaving empty platforms silent", async () => {
    const { a, f, warm, frame, words } = stage();
    await warm();
    let posted = false;
    const flag = (_x, _z, _radius, out) => {
      if (posted) Object.assign(out, { x: -8, y: 3, z: -4 });
      return posted;
    };
    const actors = { nearestMarshal: (_x, _z, _radius, out) => {
      Object.assign(out, { x: 1, y: 1.5, z: 2 });
      return true;
    } };
    a.setCrowdZones(zones, posts, actors, flag);
    f.event("yellow", centre);
    expect(words()).toHaveLength(0);
    posted = true;
    f.event("yellow", centre);
    expect(words()[0]).toMatchObject({ id: "v_marshal_flag", x: -8, y: 3, z: -4 });
    frame(null, 1);
    f.event("evacuate", centre);
    expect(words()).toHaveLength(1);
    expect(words()[0]).toMatchObject({ id: "v_marshal_back", x: 1, y: 1.5, z: 2 });
  });

  it("lets existing applause decay into results, without carrying anything into a pause or replay", async () => {
    const { a, f, warm, frame, played } = stage();
    await warm(); frame();
    const bed = f.bed;
    a.triggerCrowdCheer("record", 1.15, 0, centre);
    const applause = played.find(v => v.id === "s_record_1");
    expect(applause.on).toBe(true);
    a.setScene("results"); f.sync();
    expect(applause.on).toBe(true);
    expect(bed.on).toBe(false);
    const n = played.length;
    frame(null, 2); f.event("start", centre);
    expect(played.length).toBe(n);
    a.setScene("replay"); f.sync();
    expect(applause.on).toBe(false);
    expect(f.shots).toHaveLength(0);
    a.setScene("drive"); f.sync();
    f.event("overtake", centre);
    expect(f.shots.length).toBeGreaterThan(0);
    a.setScene("pause"); f.sync();
    expect(f.shots).toHaveLength(0);
  });

  it("allows no PA at camps, hushes a celebration on a serious crash and needs explicit good news for a health claim", async () => {
    const { a, f, played, frame, warm, words } = stage();
    await warm();
    a.setCrowdZones({ camps: [{ x: 5, y: 0, z: 1 }] }, posts);
    f.event("start", centre);
    expect(words()).toHaveLength(0);
    const cheer = played[0];
    a.crowdIncident(3, centre);
    expect(cheer.source.stop).toHaveBeenCalled();
    expect(words()[0].id).toBe("v_marshal_back");
    f.event("yellow", centre); f.event("panic", centre);
    expect(words()[0].id).toBe("v_marshal_back");
    expect(played.filter(v => v.id === "s_panic_1")).toHaveLength(1);
    frame(null, 12);
    a.triggerCrowdCheer("lead", 1, 0, centre);
    expect(played.some(v => v.id === "s_p1_2")).toBe(false);
    a.crowdRelief(1, 0, centre);
    expect(played.some(v => v.id === "v_fan_east_ok")).toBe(false);
    frame(null, 3); a.crowdRelief(1, 0, centre, .9);
    expect(words()[0].id).toBe("v_fan_east_ok");
  });

  it("yields immediately to driver speech and tyre bite, clears on mute and does not carry a call into replay", async () => {
    const { a, f, warm, frame, words } = stage();
    await warm();
    f.event("start", centre);
    const call = words()[0];
    a.setRadioDuck(true);
    expect(call.source.stop).toHaveBeenCalled();
    expect(f.crowdOut.gain.value).toBeLessThan(.2);
    frame(null, 30); f.event("yellow", centre);
    expect(words()).toHaveLength(0);
    a.setRadioDuck(false);
    a._cornerBite[2] = .53; frame();
    expect(f.carOut.gain.value).toBeLessThan(.4);
    a._cornerBite.fill(0); frame();
    expect(f.carOut.gain.value).toBe(1);
    f.event("yellow", centre);
    expect(words()).toHaveLength(1);
    a.scene = "replay"; f.sync();
    expect(words()).toHaveLength(0);
    frame(null, 30); f.event("start", centre);
    expect(words()).toHaveLength(0);
    a.setMix({ crowd: 0 });
    expect(f.shots.length).toBe(0);
  });
});

describe("public address at the front of the race", () => {
  it("announces a sustained loss once, without a second crowd reaction or a second call on regaining first", async () => {
    const { a, f, warm, words, played } = stage();
    await warm();
    a.setScene("drive");
    const held = new HeldValue(.8);
    const sample = (key, time) => {
      const change = leadChange(held, key, time, false);
      if (change) f.event("change", centre);
      return change;
    };
    expect(sample("__player__", 0)).toBeNull();
    sample("A", 1); sample("__player__", 1.4); // side-by-side flicker
    sample("A", 2); sample("B", 2.7);
    expect(sample("B", 3.4)).toBeNull();
    expect(words()).toHaveLength(0);
    const before = played.length;
    expect(sample("B", 3.6)).toBe("loss");
    expect(played.length).toBe(before + 1);
    expect(words().map(v => v.id)).toEqual(["v_booth_change"]);
    expect(sample("B", 4.6)).toBeNull();
    sample("__player__", 5);
    expect(sample("__player__", 6)).toBeNull();
    expect(played.length).toBe(before + 1);
  });

  it("drops a pass interrupted by a quiet interval, and still reports a later rival swap", () => {
    const held = new HeldValue(.8);
    held.reset("__player__");
    leadChange(held, "A", 1, false);
    leadChange(held, "A", 1.4, true);
    expect(leadChange(held, "A", 2.1, false)).toBeNull();
    expect(leadChange(held, "A", 20, false)).toBeNull();
    leadChange(held, "B", 21, false);
    expect(leadChange(held, "B", 22, false)).toBe("rivals");
    leadChange(held, "", 23, false);
    expect(leadChange(held, "C", 24, false)).toBeNull();
  });

  it.each(["radio", "pause", "replay", "hush", "crowd off", "engineer off", "spotter only"])(
    "does not queue an announcement through %s", async reason => {
      const { a, f, frame, warm, words } = stage();
      await warm();
      a.setScene("drive");
      if (reason === "radio") a.setRadioDuck(true);
      if (reason === "pause" || reason === "replay") a.setScene(reason);
      if (reason === "hush") a._crowdMood.hush = 1;
      if (reason === "crowd off") a.setMix({ crowd: 0 });
      if (reason === "engineer off") a.setMix({ engineer: 0 });
      if (reason === "spotter only") f.full = false;
      f.sync();
      f.event("change", centre);
      expect(words()).toHaveLength(0);
      a.setRadioDuck(false);
      a.setScene("drive"); a.setMix({ crowd: 1, engineer: 1 });
      f.full = true; a._crowdMood.hush = 0;
      frame(null, 30);
      expect(words()).toHaveLength(0);
    });
});

describe("nearby engines", () => {
  it.each([
    ["l_drive_a", 4680, 4300, 6880, .9],
    ["l_full_a", 7140, 6950, 11120, .9],
    ["l_over_a", 5200, 6000, 9600, 0],
  ])("starts and retunes %s against its measured firing order through a replay speed change", async (id, donor, rpm, physical, throttle) => {
    const { a, f, warm, frame } = stage();
    const car = { ...rival(-4, 0, 0), gear: 4, rpm, throttle };
    await warm([car]);
    const play = vi.spyOn(f, "play");
    frame([car]);
    const motor = f.rivals.cars[0].motor;
    expect(motor.id).toBe(id);
    const start = play.mock.calls.find(([clip]) => clip.id === id);
    expect(start[2].rate * donor).toBeCloseTo(physical, 6);
    expect(motor.source.playbackRate.value * donor).toBeCloseTo(physical, 6);
    // Stay inside the 160 ms cut hold. Even the lowest donor must remain
    // in tune as an approaching car reaches 13,000 RPM.
    for (const rate of [1, .5, 2]) {
      frame([{ ...car, rate, rpm: 8125, doppler: 1.32 }]);
      expect(f.rivals.cars[0].motor).toBe(motor);
      const data = a._field.data;
      expect(data[2 + CAR_FIELDS.rpm]).toBe(13000);
      expect(data[2 + CAR_FIELDS.pitch]).toBeCloseTo(1.32 * rate, 6);
      expect(motor.source.playbackRate.value * donor).toBeCloseTo(13000 * 1.32 * rate, 6);
    }
  });

  it("uses actual oriented wall geometry for both synthesized and recorded cars, excluding posts and overhead bridges", async () => {
    const { a, f, frame, warm } = stage();
    const r = rival(10, 0);
    const box = { pos: [5, 1, 0], half: [9, 1.5, .15], yaw: Math.PI / 2, kind: 2 };
    const screen = new SoundBarriers([box, { ...box, half: [Infinity, 1, .15] }, { ...box, pos: [1e30, 0, 0] }]);
    expect(screen.blocked(a._pose, r)).toBe(true);
    expect(screen.blocked(a._pose, { ...r, y: 8 })).toBe(false);
    expect(new SoundBarriers([{ ...box, kind: 7 }]).blocked(a._pose, r)).toBe(false);
    await warm([r]); frame([r]);
    const c = f.rivals.cars[0].motor;
    const base = c.level.gain.value, synth = a._field.data[2 + CAR_FIELDS.gain];
    f.world([box]); frame([r]);
    expect(c.level.gain.value).toBeLessThan(base * .5);
    expect(a._field.data[2 + CAR_FIELDS.gain]).toBeLessThan(synth * .5);
    expect(c.cut.frequency.value).toBeLessThan(3500);
  });

  it("holds a voice across sorting, follows RPM, throttle, Doppler and direction, and stops at a jump", async () => {
    const { f, warm, frame, listen } = stage();
    const left = rival(-5), right = rival(7, -4, 50, "other");
    await warm([left, right]); frame([left, right]);
    const [a, b] = f.rivals.cars;
    const motor = b.motor;
    expect(a.motor.pan.pan.value).toBeLessThan(0);
    expect(motor.pan.pan.value).toBeGreaterThan(0);
    expect(a.motor.source.playbackRate.value).toBeGreaterThan(motor.source.playbackRate.value);
    frame([right, left]);
    expect(b.motor).toBe(motor);
    frame([right]);
    expect(b.motor).toBe(motor);
    frame([{ ...right, brake: .6, throttle: 0 }], .3);
    expect(b.motor.id).toBe("l_over_a");
    listen(90);
    expect(b.motor).toBeNull();
  });

  it("preserves the open-air fallback, scales replay pitch and ignores disabled and duplicate motion", async () => {
    const { a, f, frame, warm } = stage();
    const r = rival(-4);
    frame([r]);
    const gain = a._field.data[2 + CAR_FIELDS.gain];
    expect(gain).toBeGreaterThan(0);
    await warm([r]); frame([r]);
    frame([r, r]);
    expect(f.rivals.cars.filter(c => c.motor)).toHaveLength(1);
    const v = f.rivals.cars[0].motor;
    const pitch = v.source.playbackRate.value;
    frame([r]);
    expect(a._field.data[2 + CAR_FIELDS.gain]).toBeLessThan(gain);
    frame([{ ...r, rate: .5 }]);
    expect(a._field.data[2 + CAR_FIELDS.pitch]).toBeCloseTo(r.doppler * .5);
    expect(v.source.playbackRate.value).toBeCloseTo(pitch * .5);
    frame([{ ...r, rpm: 0 }]);
    expect(v.on).toBe(false);
    expect(a._field.data[2 + CAR_FIELDS.gain]).toBeCloseTo(gain);
    frame([{ ...r, level: 0 }]);
    expect(f.rivals.cars.every(c => c.motor === null)).toBe(true);
  });

  it("keeps the same motors and a bounded set of responses through ten minutes of close running", async () => {
    const { f, a, ctx, warm, frame, played, fetched } = stage();
    const left = rival(-3, -4, 0), right = rival(4, -4, 0, "second");
    await warm([left, right]);
    const bytes = f.banks.bytes, count = fetched.length;
    let maxVoices = 0;
    for (let i = 0; i < 6000; i++) {
      ctx.currentTime += .08;
      frame(i % 2 ? [left, right] : [right, left]);
      if (i % 9 === 0) a.triggerCrowdCheer("overtake", 1, 0, centre);
      maxVoices = Math.max(maxVoices, f.shots.length);
    }
    expect(maxVoices).toBeLessThanOrEqual(3);
    expect(fetched).toHaveLength(count);
    expect(f.banks.bytes).toBe(bytes);
    expect(played.filter(v => v.id === "l_full_a")).toHaveLength(2);
    expect(played.filter(v => v.id.startsWith("s_flyby"))).toHaveLength(0);
    frame([{ ...left, rpm: 2100 }]);
    const before = f.rivals.cars[0].motor;
    for (const rpm of [1890, 1980, 1860]) frame([{ ...left, rpm }]);
    expect(f.rivals.cars[0].motor).toBe(before);
    expect(f.rivals.motorLevel(left.id)).toBe(1);
  });

  it("uses a single passing crest, never for formation, a stationary source, a distant near miss or a safety car", async () => {
    const { a, f, warm, frame, fly, played } = stage({ mono: true });
    await warm();
    const passes = () => played.filter(v => /s_(flyby|passwet)/.test(v.id));
    for (let i = 0; i < 90; i++) frame([rival(-4, 0)]);
    fly(false, { speed: 0 }); fly(false, {}, -18); fly(false, { safety: true });
    expect(passes()).toHaveLength(0);
    frame(null); fly();
    expect(passes()).toHaveLength(1);
    expect(passes()[0].pan).toBeUndefined();
    frame(null); a._wet = .9; await warm([rival(-25)]);
    fly(true);
    expect(passes()).toHaveLength(2);
    expect(passes()[1].id).toMatch(/^s_passwet/);
    a.setMix({ rivals: 0 });
    expect(f.rivals.cars.every(c => c.motor === null)).toBe(true);
  });
});
