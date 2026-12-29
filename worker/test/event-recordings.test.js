import { it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { EventRecordings } from "../public/js/event-recordings.js";
import { EVENTS } from "../public/js/event-catalog.js";
import { crashStruct } from "../public/js/crash-audio.js";

function fixture(compact = false) {
  const files = [], seen = new Set();
  const param = () => ({ value: 0, setTargetAtTime(value) { this.value = value; } });
  const node = () => ({
    playbackRate: param(), gain: param(), frequency: param(), Q: param(), pan: param(),
    connect(n) { return n; }, disconnect() {}, stop() {},
    start(at, offset, length) {
      const clips = EVENTS[this.buffer.key].clips;
      const id = Object.keys(clips).find(id => clips[id][0] / 48000 === offset);
      expect(clips[id][1] / 48000).toBe(length);
      seen.add(id);
    },
  });
  const ctx = {
    currentTime: 10, state: "running", sampleRate: 48000, createBufferSource: node,
    createGain: node, createStereoPanner: node, createBiquadFilter: node,
    async decodeAudioData(data) {
      const key = Object.keys(EVENTS).find(k => EVENTS[k].bytes === data.byteLength);
      const { frames: length, channels = 2 } = EVENTS[key];
      return { key, length, numberOfChannels: channels, duration: length / 48000 };
    },
  };
  const a = {
    ctx, audible: true, scene: "drive", _lastCam: "cockpit", _damageEngine: 0, _damageRadiator: 0,
    _damageScrape: 0, _marbleLevel: 0, _pose: { set: true, x: 0, y: 0, z: 0, rx: 1, ry: 0, rz: 0 },
    trackside: { unlocked: true, places: [{}] }, mix: { master: 1, gears: 1, tires: 1, road: 1, crowd: 1, engineer: 1 },
    channels: { gears: node(), exhaust: node(), tires: node(), road: node() },
    impactBus: node(), radioGate: node(), radioOut: node(), impactGate: node(), brakeHeat: [.3, .3, .3, .3],
  };
  const e = new EventRecordings(a, { compact, get: async url => {
    files.push(url);
    return new Response(readFileSync(new URL("../public" + url, import.meta.url)));
  } });
  const warm = async () => {
    for (let n = 0; n < 8; n++) {
      e.watch(ctx.currentTime++);
      await new Promise(resolve => setTimeout(resolve, 0));
    }
  };
  const advance = (dt = 1) => {
    for (const v of e.voices) v.source.onended();
    ctx.currentTime += dt;
  };
  return { a, ctx, e, files, seen, warm, advance };
}

it("uses only the inside paddle for selecting reverse and keeps the return-to-first recording", async () => {
  const { a, e, seen, warm, advance } = fixture();
  await warm();
  e.shift(1, 0, 0, 900);
  expect([...seen]).toEqual(["s_paddle_1"]);
  advance();
  e.shift(0, 1, 0, 900);
  expect([...seen]).toEqual(["s_paddle_1", "s_first_1", "s_paddle_2"]);
  advance();
  a._lastCam = "chase";
  e.shift(1, 0, 0, 900);
  expect([...seen]).toHaveLength(3);
});

it("reconciles every race slice by ID, bank and sample interval", () => {
  const rows = JSON.parse(readFileSync(new URL("../public/listen/catalog.json", import.meta.url)));
  const ids = new Set();
  for (const row of rows.filter(r => r.route === "event")) {
    expect(row.kind).toBe("Shots");
    expect(EVENTS[row.raceBank].clips[row.id]).toEqual([row.raceStart, row.raceFrames]);
    ids.add(row.id);
  }
  expect(ids.size).toBe(312);
  expect(rows.filter(r => r.route)).toHaveLength(613);
  // Four new wet contacts postdate the original 1,257-item library.
  for (let i = 1; i <= 4; i++) ids.add("x_wetlock_" + i);
  expect(ids).toEqual(new Set(Object.values(EVENTS).flatMap(bank => Object.keys(bank.clips))));
});

it("reaches every edit from distinct driving, damage, signal and spectator events", async () => {
  const { a, ctx, e, warm, seen, advance } = fixture();
  await warm();
  expect(e.banks.bytes).toBeLessThanOrEqual(28 * 1048576);
  expect(e.banks.cache.size).toBe(6);
  const step = (speed, throttle, line = 0, broken = false) => {
    advance(.23);
    e.motion(ctx.currentTime, speed, 1, throttle, line, false, broken);
  };
  for (let n = 0; n < 4; n++) {
    for (const kind of ["ready", "go", "slow", "purple", "green", "invalid", "pit_confirm",
      "radioin", "radioout", "klaxon", "drs_open", "drs_close"]) {
      advance();
      e.signal(kind);
    }
    advance(); e.tearOff();
    advance(); e.shift(0, 1, 1, 7800);
    advance(); e.shift(2, 3, 1, 8800);
    advance(); e.shift(4, 3, .1, 8000);
    advance(); e.lift(7100, .7);
    advance(); e.splash(n % 2, .7);
    advance(); e.bounce(true, .7, .4);
    advance(); e.blowout(-.7, .9);
    for (const part of ["nose_cone", "rear_wing", "front_wing_l", "mirror_r", "diffuser", "wheel_1"]) {
      advance(); e.detach(part, -.4);
    }
    advance(6); e.damage(.6, .42, .58, 55);
    advance(); e.damage(.6, .42, .9, 55);
    for (const tag of ["tree", "rock", "foam_board", "cone", "coach", "truck", "parked_car", "tent",
      "table", "grill", "booth", "stand", "fence", "sign", "restroom", "tower", "jumbotron"]) {
      advance();
      e.object(crashStruct(tag), tag, [.15, .35, .72, 1][n], -.4);
    }
    advance(7);
    a.brakeHeat.fill(.2);
    step(0, 0); step(4, .45); step(21, 0); step(20, .9);
    step(18, .1, .9); step(2, 0, .62); step(0, 0);
    step(3, .91); step(25, .9);
    a.brakeHeat.fill(.82); a._marbleLevel = .5;
    step(19, .1, .84);
    a._marbleLevel = 0; a.brakeHeat.fill(.74);
    step(.5, 0, 0, true);
    for (let i = 0; i < 4; i++) {
      advance();
      e.wheel(i, true, i === 0 ? .7 : 0, i === 1 || i === 3 ? 1.6 : 0, i === 2 ? .51 : 0, 35, .7, .6);
      e.playWheelAttacks();
      advance();
      e.wheel(i, true, 0, .45, .04, 33, 0, 0);
      e.playWheelAttacks();
    }
  }
  for (const name of ["start", "lead", "sector", "pb", "finish", "record", "gasp", "ooh", "dismay", "relief"]) {
    for (let i = 0; i < 16; i++) {
      const clip = e.crowd(name);
      if (clip) seen.add(clip.id);
    }
  }
  a._wet = .65;
  for (let i = 0; i < 4; i++) {
    advance();
    e.wheel(i, true, .75, 0, -.67, 32, .85, 0);
    e.playWheelAttacks();
  }
  const missing = [...e.banks.cuts.keys()].filter(id => !seen.has(id));
  expect(missing).toEqual([]);
  expect(seen.size).toBe(316);
});

it("holds playback until consent, respects memory and never replays a cold event", async () => {
  const { a, ctx, e, files, warm, seen } = fixture(true);
  a.trackside.unlocked = false;
  e.sync();
  a.trackside.unlocked = true;
  for (const scene of ["menu", "pause", "replay"]) { a.scene = scene; e.watch(ctx.currentTime); }
  expect(files).toEqual([]);
  a.scene = "drive";
  e.signal("go");
  await warm();
  expect(files).toEqual(["/events/signals.mp3", "/events/drive.mp3", "/events/rotors.mp3"]);
  expect(e.banks.bytes).toBeLessThan(8 * 1048576);
  a.mix.engineer = 0; e.signal("radioin");
  a._lastCam = "tv"; e.shift(1, 2, .8, 7650);
  a._lastCam = "cockpit"; a.score = "incident"; e.signal("green");
  expect(seen.size).toBe(0);
  a.score = "drive";
  e.shift(0, -1, .3, 2100); e.shift(-1, 0, .1, 1600);
  expect(seen.size).toBe(0);
  e.shift(1, 2, 1, 7000); e.signal("go");
  expect(e.voices).toHaveLength(3);
  a.muted = true; e.sync();
  expect(e.voices).toHaveLength(0);
  expect(e.banks).toBeNull();
});

it("uses wheel side and hysteresis, leaves airborne and early grip hints alone", async () => {
  const { e, ctx, warm, advance, seen } = fixture();
  await warm();
  e.motion(ctx.currentTime, 30, 3, .5, 0, false, false);
  for (let i = 0; i < 4; i++) {
    advance();
    e.wheel(i, false, 1, 3, 1, 40, 1, 0);
    e.wheel(i, true, .05, .66, .02, 40, .12, 0);
    e.playWheelAttacks();
    expect(seen.size).toBe(i);
    e.wheel(i, true, .67, .5, -.74, 40, .8, 0);
    e.playWheelAttacks();
    expect(Math.sign(e.voices.at(-1).pan.pan.value)).toBe(i % 2 ? 1 : -1);
    advance();
    e.wheel(i, true, .67, .5, -.74, 40, .8, 0);
    e.wheel(i, false, 0, 0, 0, 40, 0, 0);
    e.playWheelAttacks();
    expect(seen.size).toBe(i + 1);
  }
});

it("balances simultaneous locks by strength before consuming the one-shot cooldown", async () => {
  const { e, ctx, warm, advance } = fixture();
  await warm();
  e.motion(ctx.currentTime, 38, 3, 0, .7, false, false);
  const lock = (weights, order) => {
    advance();
    for (const i of order) {
      e.wheel(i, true, weights[i], 0, -weights[i], 38, .7, 0);
    }
    e.playWheelAttacks();
    expect(e.voices).toHaveLength(1);
    const shot = e.voices[0];
    expect(shot.id).toMatch(/^s_lockchirp_/);
    expect(shot.first).toBe(ctx.currentTime);
    expect(shot.level.gain.value).toBe(.15);
    for (let i = 0; i < 4; ++i) e.wheel(i, false, 0, 0, 0, 38, 0, 0);
    return shot.pan.pan.value;
  };
  for (const order of [[0, 1, 2, 3], [3, 2, 1, 0]]) {
    for (const pair of [[1, 1, 0, 0], [0, 0, 1, 1], [1, 0, 0, 1], [0, 1, 1, 0], [1, 1, 1, 1]]) {
      expect(lock(pair, order)).toBe(0);
    }
    expect(lock([1, 0, 1, 0], order)).toBeCloseTo(-.595);
    expect(lock([0, 1, 0, 1], order)).toBeCloseTo(.595);
    expect(lock([.41, 1, 0, 0], order)).toBeCloseTo(.68 * .59 / 1.41);
    expect(lock([1, .41, 0, 0], order)).toBeCloseTo(-.68 * .59 / 1.41);
  }
});

it("keeps lateral, spin and recovery cues separate and gives locks the last free voice", async () => {
  const { e, ctx, warm, advance } = fixture(true);
  await warm();
  e.motion(ctx.currentTime, 35, 3, 0, .5, false, false);
  for (let i = 0; i < 4; i++) e.wheel(i, true, 0, i === 3 ? 3.2 : 1.6, 0, 35, 0, 0);
  e.playWheelAttacks();
  expect(e.voices.map(v => v.id)).toEqual(["s_turnchirp_1", "s_slidesnap_1"]);
  expect(e.voices[0].pan.pan.value).toBe(0);
  expect(e.voices[1].pan.pan.value).toBeCloseTo(.17);
  advance();
  for (let i = 0; i < 4; i++) e.wheel(i, true, 0, 0, .03, 35, 0, 0);
  e.playWheelAttacks();
  expect(e.voices.map(v => v.id)).toEqual(["s_recover_1"]);
  expect(e.voices[0].pan.pan.value).toBe(0);
  advance();
  for (let i = 2; i < 4; i++) e.wheel(i, true, 0, 0, i === 2 ? .6 : .3, 35, 0, .9);
  e.playWheelAttacks();
  expect(e.voices[0].id).toBe("s_spinstart_1");
  expect(e.voices[0].pan.pan.value).toBeCloseTo(-.17);
  e.signal("ready");
  expect(e.voices).toHaveLength(2);
  e.wheel(2, true, 0, 0, 0, 35, 0, 0);
  e.wheel(1, true, .8, 0, -.8, 35, 1, 0);
  e.playWheelAttacks();
  expect(e.voices.at(-1).id).toBe("s_lockchirp_1");
});

it("keeps staggered onsets on their own side, never replaying a suppressed or reset shot", async () => {
  const { e, ctx, warm, advance, seen } = fixture();
  await warm();
  e.motion(ctx.currentTime, 35, 3, 0, .5, false, false);
  const lock = (i, speed = 35) => e.wheel(i, true, .9, 0, -.9, speed, .8, 0);
  lock(1, 2.9);
  e.playWheelAttacks();
  expect(seen.size).toBe(0);
  lock(1);
  e.playWheelAttacks();
  expect(e.voices.at(-1).pan.pan.value).toBeCloseTo(.68);
  advance(.12);
  lock(0);
  e.playWheelAttacks();
  advance(.25);
  lock(0);
  e.playWheelAttacks();
  expect(seen.size).toBe(1);
  lock(2);
  e.playWheelAttacks();
  expect(e.voices.at(-1).pan.pan.value).toBeCloseTo(-.51);
  advance();
  lock(3);
  e.clear(false);
  e.playWheelAttacks();
  expect(seen.size).toBe(2);
});

it("plays one radio-ducked cue without a stereo panner", async () => {
  const { a, e, ctx, warm } = fixture();
  await warm();
  ctx.createStereoPanner = undefined;
  a._radioDuckActive = true;
  e.motion(ctx.currentTime, 35, 3, 0, .5, false, false);
  for (let i = 0; i < 4; ++i) e.wheel(i, true, 1, 0, -1, 35, .8, 0);
  e.playWheelAttacks();
  expect(e.voices).toHaveLength(1);
  expect(e.voices[0].pan).toBeUndefined();
  expect(e.voices[0].level.gain.value).toBeCloseTo(.15 * .34);
});

it("keeps ordinary wall hits procedural and drops duplicate or distant object transients", async () => {
  const { e, warm, seen } = fixture();
  await warm();
  e.object(crashStruct("wall"), "wall", 1, 0);
  e.object(crashStruct("tent"), "tent", 1, 0, { x: 95, y: 0, z: 0 });
  e.object(crashStruct("sign"), "sign", .17, .8);
  e.object(crashStruct("sign"), "sign", .94, .8, null, true);
  e.bounce(false, .8, .1);
  expect([...seen]).toEqual(["s_sign_1"]);
});

it("keeps a pending bank across a camera cut while a full reset still cancels it", async () => {
  const { e, ctx, files } = fixture();
  e.watch(ctx.currentTime);
  const request = e.banks.jobs.get("signals");
  expect(request).toBeTruthy();
  e.clear(false);
  e.watch(ctx.currentTime + .5);
  expect(e.banks.jobs.get("signals")).toBe(request);
  expect(await request.result).toBeTruthy();
  expect(files).toEqual(["/events/signals.mp3"]);
  e.watch(ctx.currentTime + .8);
  const drive = e.banks.jobs.get("drive");
  e.clear();
  expect(await drive.result).toBeNull();
  expect(e.banks.jobs.size).toBe(0);
});

it("changes the lock sound in the wet without defeating cooldown or pan", async () => {
  const { a, e, ctx, warm, advance } = fixture(true);
  await warm();
  e.motion(ctx.currentTime, 30, 3, 0, .8, false, false);
  const attack = (i, wet) => {
    a._wet = wet;
    e.wheel(i, true, .87, 0, -.8, 30, .8, 0);
    e.playWheelAttacks();
  };
  attack(1, .6);
  expect(e.voices).toHaveLength(1);
  expect(e.voices[0].id).toBe("x_wetlock_1");
  expect(e.voices[0].pan.pan.value).toBeCloseTo(.68);
  advance(.08);
  attack(0, .35);
  // Ended voices stay in the pool until the next eligible attack.
  expect(e.voices.some(v => v.on)).toBe(false);
  advance(.25);
  attack(2, .35);
  expect(e.voices[0].id).toBe("s_lockchirp_1");
  expect(e.voices[0].pan.pan.value).toBeCloseTo(-.51);
});

it("reserves the lock accent for slip even during a hot, hard wet stop", async () => {
  const { a, e, ctx, warm, seen, advance } = fixture();
  await warm();
  a._wet = .8;
  a.brakeHeat.fill(.85);
  e.motion(ctx.currentTime, 40, 3, 0, 0, false, false);
  for (let n = 0; n < 4; n++) {
    advance(.06);
    for (let i = 0; i < 4; i++) e.wheel(i, true, .08, 0, -.06, 35, .95, 0);
    e.playWheelAttacks();
    e.motion(ctx.currentTime, 35, 3, 0, .95, false, false);
  }
  expect([...seen]).toEqual(["s_press_1", "s_pad_1", "s_bitesqueal_1"]);
});

it("ties the two film pulls to an active cockpit, available audio and the road mix", async () => {
  const { a, e, files, warm, seen, advance } = fixture(true);
  a.mix.gears = a.mix.exhaust = 0;
  e.tearOff();
  await warm();
  expect(files).toContain("/events/drive.mp3");
  // No late playback for a missed pull. Do not advance the rotation
  // on mute, external camera, grid, pause, replay or serious incident.
  for (const change of [{ muted: true }, { _lastCam: "chase" }, { _lastCam: "tv" },
    { scene: "grid" }, { scene: "pause" }, { scene: "replay" }, { score: "incident" }, { still: true }]) {
    const key = Object.keys(change)[0], old = a[key];
    Object.assign(a, change);
    e.tearOff();
    a[key] = old;
  }
  a.mix.road = 0;
  e.tearOff();
  expect(seen.size).toBe(0);
  a.mix.road = 1;
  e.tearOff();
  e.tearOff();
  expect([...seen]).toEqual(["s_tearoff_1"]);
  expect(e.voices).toHaveLength(1);
  const v = e.voices[0];
  expect(v.cut.frequency.value).toBeGreaterThan(4700);
  advance(.21);
  e.tearOff();
  expect([...seen]).toEqual(["s_tearoff_1"]);
  advance(.02);
  a._lastCam = "helmet";
  e.tearOff();
  expect([...seen]).toEqual(["s_tearoff_1", "s_tearoff_3"]);
  expect(e.voices[0].id).toBe("s_tearoff_3");
  for (const id of seen) expect(EVENTS.drive.clips[id][1]).toBe(9120);
  for (const [wet, id] of [[.7, 1], [.9, 1], [0, 1], [0, 3]]) {
    advance(.3);
    a._wet = wet;
    e.tearOff();
    expect(e.voices[0].id).toBe("s_tearoff_" + id);
  }
});
