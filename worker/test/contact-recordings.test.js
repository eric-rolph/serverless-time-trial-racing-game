import { describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { EngineAudio } from "../public/js/audio.js";
import { CONTACTS } from "../public/js/contact-catalog.js";
import { hitStrength } from "../public/js/contact-recordings.js";
import { ContactWalls, contactSpeed, isPanelRub } from "../public/js/contact-motion.js";
import { WorldLog } from "../public/js/replay.js";
import { TICK_RATE } from "../public/js/sim.js";
import { parseTrack } from "../public/js/track.js";

const wall = (kind, x = 1.14, z = 0) => ({ kind, pos: [x, .55, z], half: [.2, .55, 12], yaw: 0 });
const car = (speed, x = 0, z = 0) => ({ pos: [x, .5, z], linVel: [0, 0, speed], quat: [0, 0, 0, 1] });
const hit = (kind, speed, impulse = speed * 520, x = .95) => ({
  approachSpeed: speed, impulse, colliderKind: kind, material: kind === 9 ? 1 : kind,
  localPos: [x, .12, .6], worldPos: [x, .62, .6], worldNormal: [-Math.sign(x), 0, 0],
});
const param = () => ({ value: 0, setTargetAtTime(v) { this.value = v; } });
const node = () => ({ connect(target) { this.target = target; return target; }, disconnect() {},
  playbackRate: param(), gain: param(), frequency: param(), pan: param(), Q: param(), stop: vi.fn() });

function stage({ compact = false, sampleRate = 48000, mono = false, fetch } = {}) {
  const a = new EngineAudio(), f = a.contacts, started = [], received = [];
  const ctx = {
    state: "running", sampleRate, currentTime: 1,
    createGain: node, createBiquadFilter: node, createStereoPanner: mono ? null : node,
    createBufferSource: () => ({ ...node(), start(t, offset, duration) {
      const pairs = Object.entries(CONTACTS[this.buffer.key].clips);
      const [id, [start, count]] = pairs.find(([, [s,n]]) => offset >= s/48000 && offset < (s+n)/48000);
      if (this.loop) {
        expect(this.loopStart).toBeCloseTo(start / 48000);
        expect(this.loopEnd).toBeCloseTo((start + count) / 48000);
      } else {
        expect(offset + duration).toBeCloseTo((start + count) / 48000);
        // Keep enough of every concrete and panel take for the opening
        // crossfade even at quarter speed with the .44 rate floor.
        if (/^(wall|panel)_\d+$/.test(id)) expect(duration).toBeGreaterThan(.38 * .44 / .25);
      }
      started.push(id);
    } }),
    decodeAudioData: async ({ key }) => ({ key, numberOfChannels: 2, duration: CONTACTS[key].frames/48000,
      length: Math.round(sampleRate * CONTACTS[key].frames / 48000) }),
  };
  Object.assign(a, { ctx, _built: true, still: false, impactBus: node(), impact: vi.fn(), playCarContact: vi.fn() });
  f.options = { compact, get: fetch ?? (async url => {
    const key = url.match(/^\/contacts\/(\w+)\.mp3$/)[1];
    received.push(key);
    return { ok: true, arrayBuffer: async () => ({ key, byteLength: CONTACTS[key].bytes }) };
  }) };
  const frame = (s = null, dt = .025) => { ctx.currentTime += dt; f.update(s, ctx.currentTime); };
  async function warm() {
    a.trackside.unlocked = true;
    for (let i = 0; i <= Object.keys(CONTACTS).length; ++i) {
      frame(null, .3);
      await Promise.all([...f.banks.jobs.values()].map(j => j.result));
    }
  }
  return { a, f, ctx, frame, warm, started, received };
}

describe("contact motion", () => {
  it.each([[4.599, true], [4.6, false], [4.601, false]])(
    "keeps the solver's panel damage boundary at %s m/s in recordings", (speed, light) => {
      const log = new WorldLog(), h = { ...hit(9, Math.fround(speed)), colliderId: 0x40000001, flags: 0 };
      log.capture({ impacts: () => [h] }, 10, false);
      const saved = new WorldLog(log.saved).hit(0, WorldLog.blankHit());
      expect(isPanelRub(hit(9, speed))).toBe(light);
      expect(isPanelRub(h)).toBe(light);
      expect(isPanelRub(saved)).toBe(light);
      expect(isPanelRub(hit(1, speed))).toBe(false);
    });

  it("separates normal impulse, lateral slip and car spin", () => {
    expect(hitStrength(10, 2400)).toBeGreaterThan(hitStrength(10, 180));
    expect(hitStrength(10, 0)).toBe(0);
    expect(hitStrength(Infinity, 2000)).toBe(0);
    const h = hit(9, 1), s = car(54);
    expect(contactSpeed(h, s, car(54))).toBe(0);
    expect(contactSpeed(h, s, car(48))).toBe(6);
    expect(contactSpeed(h, s, { vel: [0,0,48] })).toBe(6);
    expect(contactSpeed(h, s, null)).toBe(0);
    expect(contactSpeed(h, s, { speed: 48, x: 2, z: 0, qx: 0, qy: 0, qz: 0, qw: 1 })).toBe(6);
    s.angVel = [0, 2, 0];
    expect(contactSpeed(h, s, car(48))).toBeCloseTo(6 - 2 * .95);
    s.linVel[0] = 25;
    expect(contactSpeed(h, s, car(48))).toBeCloseTo(6 - 2 * .95);
  });

  it.each(["club","gp","week-902651"])("reads the actual %s rail orientations in addition to world boxes", layout => {
    const src = new URL("../../assets/tracks/" + layout + "/track.bin", import.meta.url);
    const { props } = parseTrack(Uint8Array.from(readFileSync(src)).buffer);
    const rails = props.filter(p => p.type === 1);
    expect(rails.length).toBeGreaterThan(0);
    const { f } = stage();
    f.world([wall(2)], props);
    expect(f.walls.slide(car(21))?.kind).toBe(2);
    for (const p of rails) {
      const yaw = p.yaw + (p.half[0] > p.half[2] ? Math.PI/2 : 0);
      const c = Math.cos(yaw), s = Math.sin(yaw), d = Math.min(p.half[0],p.half[2]) + .94;
      const v = { pos: [p.pos[0]+c*d,p.pos[1]+.32,p.pos[2]-s*d],
        linVel: [24*s,0,24*c], quat: [0, Math.sin(yaw/2), 0, Math.cos(yaw/2)] };
      const touch = f.walls.slide(v);
      expect(touch?.kind).toBe(1);
      expect(touch.speed).toBeGreaterThan(23);
    }
  });

  it("distinguishes sliding from a near miss, a rebound, another deck or a tyre stack", () => {
    const walls = new ContactWalls([wall(1), wall(0, -1.12)]);
    expect(walls.slide(car(41))).toMatchObject({ speed: 41, pan: -.85, kind: 1 });
    const fence = new ContactWalls([{ ...wall(1), half: [12,.55,.2], yaw: -Math.PI/2 }]);
    expect(fence.slide(car(41))).toMatchObject({ speed: 41, pan: -.85, kind: 1 });
    expect(walls.slide(car(41, -.03))).toBeNull();
    expect(walls.slide(car(41, -.03), 1)).toBeTruthy();
    expect(walls.slide(car(41, -.03), 2)).toBeNull();
    expect(walls.slide(car(41, -.14), 1)).toBeNull();
    expect(walls.slide(car(41, 0, 15))).toBeNull();
    expect(walls.slide(car(0))).toBeNull();
    const s = car(23);
    s.linVel[0] = -4;
    expect(walls.slide(s)).toBeNull();
    s.linVel[0] = 0;
    s.pos[1] += 4;
    expect(walls.slide(s)).toBeNull();
    const turn = new ContactWalls([{ ...wall(2), yaw: Math.PI/2, pos: [0,.5,-1.14] }]);
    s.pos[1] = .5; s.quat = [0,Math.SQRT1_2,0,Math.SQRT1_2]; s.linVel = [18,0,0];
    expect(turn.slide(s)?.speed).toBeCloseTo(18);
  });
});

describe("contact recordings", () => {
  it("reaches every packaged ID through the player and debris paths without loading adjacent slices", async () => {
    const { a, f, frame, warm, started } = stage();
    await warm();
    const dir = new URL("../public/contacts/", import.meta.url);
    expect(readdirSync(dir).sort()).toEqual(Object.keys(CONTACTS).map(k => k + ".mp3").sort());
    const ids = [];
    for (const [key, bank] of Object.entries(CONTACTS)) {
      expect(readFileSync(new URL(key + ".mp3", dir)).length).toBe(bank.bytes);
      ids.push(...Object.keys(bank.clips));
    }
    expect(ids).toHaveLength(50);
    expect(ids.filter(id => !id.startsWith("s_"))).toHaveLength(32);
    expect(ids.filter(id => id.includes("_loop_"))).toHaveLength(6);
    for (const kind of [0,1,2]) for (let i = 0; i < 2; i++) {
      frame(null, .62);
      a.vehicleImpact(hit(kind, 6 + 12*i), .52, car(16));
      frame(null, .62);
      a.debrisBounce(.53, kind, .12);
    }
    for (const speed of [1,2,3,4,1,2,3,4,6,8,9,15]) {
      frame(null, .32);
      const h = hit(9, speed);
      if (speed === 15) h.localPos[2] = 2;
      a.vehicleImpact(h, .6, car(32), car(32));
    }
    for (const kind of [1,2,9]) {
      f.world(kind === 9 ? [] : [wall(kind)]);
      for (let i = 0; i < 5; i++) {
        const s = car(29);
        for (let j = 0; j < 19; j++) {
          if (kind === 9) a.vehicleImpact(hit(9, .2), .16, s, car(20));
          frame(s);
        }
        frame(null, .2);
      }
    }
    expect(new Set(started)).toEqual(new Set(ids));
    expect(f.banks.bytes).toBeLessThanOrEqual(f.banks.limit);
    expect(f.banks.evictions).toBe(0);
  });

  it("varies the body knock with contact position and reserves the heavy take for higher loads", async () => {
    const { a, f, frame, warm, started } = stage();
    await warm();
    const tap = (z, impulse = 600) => {
      frame(null, .65);
      const h = hit(9, 3, impulse);
      h.localPos[2] = h.worldPos[2] = z;
      a.vehicleImpact(h, .3, car(32), car(32));
      return f.shots.at(-1);
    };
    const rear = tap(-1.2);
    tap(0);
    const front = tap(1.2);
    expect(started).toEqual(["kiss_1","s_touch_1","kiss_2","s_touch_3","kiss_3","s_touch_1"]);
    expect(front.pan.pan.value).toBeCloseTo(rear.pan.pan.value);
    expect(front.source.playbackRate.value).toBeGreaterThan(rear.source.playbackRate.value + .1);
    expect(front.cut.frequency.value).toBeGreaterThan(rear.cut.frequency.value + 200);
    expect(tap(0, 1450).id).toBe("s_touch_2");
    expect(tap(0, 1450).id).not.toBe("s_touch_2");
  });

  it("keeps the tap on the struck side as engine load masks it in the cockpit", async () => {
    const { a, f, frame, warm } = stage();
    await warm();
    function level(camera, load) {
      a._lastCam = camera;
      a.loadTarget = load;
      frame(null, .9);
      a.vehicleImpact(hit(9, 2), .3, car(34), car(34));
      const voice = f.shots.at(-1);
      expect(voice.pan.pan.value).toBeLessThan(-.6);
      return voice.level.gain.value;
    }
    const low = level("cockpit", .2);
    const high = level("cockpit", 1);
    expect(high).toBeGreaterThan(low * 1.3);
    expect(high).toBeLessThan(low * 1.5);
    expect(level("chase", .2)).toBeCloseTo(level("chase", 1));
  });

  it("starts without a fresh hit, rolls across a rail joint and releases on separation", async () => {
    const { a, f, frame, warm, started } = stage();
    await warm();
    f.world([wall(1), wall(1, 1.14, 24)]);
    const s = car(12);
    s.linVel[0] = .24;
    for (let i = 0; i < 84; i++) { s.pos[2] = i*.3; frame(s); }
    expect(a.impact).not.toHaveBeenCalled();
    expect(started).toEqual(["rail_1", "rail_loop_1"]);
    const voice = f.loop, initial = voice.level.gain.value;
    expect(voice.pan.pan.value).toBeLessThan(0);
    s.linVel[2] = 36;
    frame(s);
    expect(voice.level.gain.value).toBeGreaterThan(initial);
    a._cornerBite[0] = .55;
    frame(s);
    expect(voice.level.gain.value).toBeLessThan(initial);
    s.pos[0] = -.18;
    frame(s);
    expect(voice.source.stop).toHaveBeenCalledOnce();
    expect(f.loop).toBeNull();
  });

  it.each([false, true])("keeps concrete abrasion separate from knocks even with compact banks %s", async compact => {
    const { a, f, frame, warm, started } = stage({ compact, sampleRate: 44100 });
    await warm();
    f.world([wall(2)]);
    const s = car(7.5);
    s.linVel[0] = .18;
    for (let j = 0; j < 12; j++) frame(s);
    expect(a.impact).not.toHaveBeenCalled();
    expect(started).toEqual([compact ? "wall_3" : "wall_1", "wall_loop_1"]);
    for (const voice of [f.edge, f.loop]) {
      expect(voice.level.target.type).toBe("highpass");
      expect(voice.level.target.frequency.value).toBeGreaterThan(100);
      const peak = voice.level.target.target;
      expect(peak.type).toBe("peaking");
      expect(peak.frequency.value).toBeGreaterThan(1500);
      expect(peak.target).toBe(voice.cut);
      expect(voice.pan.pan.value).toBeLessThan(0);
    }
    const level = f.loop.level.gain;
    for (let j = 0; j < 10; j++) frame(s);
    const rolling = level.value;
    expect(rolling).toBeGreaterThan(0);
    a._cornerBite[0] = .25;
    frame(s);
    expect(level.value).toBeLessThan(rolling * .5);
    s.pos[0] = -.18;
    frame(s);
    expect(f.loop).toBeNull();
  });

  it("lets a faster scrape decay briefly on separation and stops promptly on a cut", async () => {
    const { f, ctx, frame, warm } = stage();
    await warm();
    function release(speed, cut) {
      f.world([wall(2)]);
      const s = car(speed);
      for (let i = 0; i < 24; ++i) frame(s);
      const source = f.loop.source;
      if (cut) f.clear();
      else {
        s.pos[0] = -.18;
        frame(s);
      }
      expect(f.loop).toBeNull();
      expect(source.stop).toHaveBeenCalledOnce();
      return source.stop.mock.calls[0][0] - ctx.currentTime;
    }
    const slow = release(9, false), fast = release(40, false), cut = release(40, true);
    expect(fast).toBeGreaterThan(slow);
    expect(fast).toBeLessThan(.20);
    expect(slow).toBeGreaterThan(cut);
    expect(cut).toBeLessThan(.08);
  });

  it("keeps the moving panel rub alive below both hit and visual cooldowns without extra strikes", async () => {
    const { a, f, frame, warm, started } = stage();
    await warm();
    const s = car(39), r = car(34);
    for (let i = 0; i < 45; i++) {
      a.vehicleImpact(hit(9, i ? (i < 20 ? .26 : .85) : 2.7), .3, s, r);
      frame(s, .01);
    }
    expect(started).toEqual(["kiss_1","s_touch_1","panel_1","panel_loop_1"]);
    expect(a.playCarContact).toHaveBeenCalledOnce();
    expect(f.loop.level.target.type).toBe("highpass");
    const peak = f.loop.level.target.target;
    expect(peak.type).toBe("peaking");
    expect(peak.frequency.value).toBeLessThan(1200);
    for (const shot of f.shots) expect(shot.level.target.target).toBe(shot.cut);
    a.vehicleImpact(hit(9, .2), .3, s, s);
    frame(s);
    expect(f.loop).toBeNull();
  });

  const playback = [.25, .5, 1, 2].flatMap(rate => [[rate, 30], [rate, 60]]);
  it.each(playback)("replays a panel rub at %s× and %s Hz with one unchanged hit and one roll", async (rate, fps) => {
    const { a, f, ctx, warm, started } = stage();
    a.setScene("replay");
    a._lastCam = "cockpit";
    await warm();
    // Exercise the actual event thinning. At ¼× these samples are 110 ms
    // apart. At 2× a single 30 Hz display frame can contain three of them.
    const log = new WorldLog(), s = car(39), other = car(34), start = 2 * TICK_RATE;
    for (let i = 0; i < .6 * TICK_RATE; ++i) {
      const h = { ...hit(9, i ? .85 : 2.7), colliderId: 0x40000001, flags: 0 };
      log.capture({ impacts: () => [h] }, start + i, false);
    }
    const ev = WorldLog.blankHit(), t0 = ctx.currentTime;
    let next = 0, strike;
    for (let j = 0; j * rate / fps < .8; ++j) {
      ctx.currentTime = t0 + j / fps;
      const tick = start + Math.round(j * rate * TICK_RATE / fps);
      while (log.hitTick(next) <= tick) {
        a.vehicleImpact(log.hit(next, ev), .3, s, other, "", log.hitTick(next) / TICK_RATE);
        ++next;
      }
      f.update(s, ctx.currentTime, rate, tick / TICK_RATE);
      if (!j) strike = f.shots[0];
      const elapsed = (tick - start) / TICK_RATE;
      if (elapsed > .32 && elapsed < .6) expect(f.loop).toBeTruthy();
    }
    const strength = hitStrength(2.7, 2.7 * 520);
    expect(strike.level.gain.value).toBeCloseTo(.194 + .74 * Math.sqrt(strength));
    expect(a.playCarContact.mock.calls).toEqual([[.18, 2.7, -.95 * .85, true]]);
    expect(started).toEqual(["kiss_1","s_touch_1","panel_1","panel_loop_1"]);
    expect(f.loop).toBeNull();
    expect(f.edge).toBeNull();
  });

  it("keeps two separate taps at double speed even when the audio frames fall within the hold window", async () => {
    const { a, f, ctx, warm, started } = stage();
    await warm();
    for (const when of [1, 1.15]) {
      a.vehicleImpact(hit(9, 1), .16, car(35), car(27), "", when);
      f.update(car(35), ctx.currentTime, 2, when);
      ctx.currentTime += .075;
    }
    f.update(car(35), ctx.currentTime, 2, 1.3);
    expect(started).toEqual(["kiss_1","kiss_2"]);
    expect(a.playCarContact).toHaveBeenCalledTimes(2);
  });

  it("doesn't invent a rub on a glancing hit with immediate separation", async () => {
    const { a, frame, warm, started } = stage();
    await warm();
    a.vehicleImpact(hit(9, 2), .2, car(43), car(27));
    for (let i = 0; i < 20; i++) frame(car(43), .016);
    expect(started).toEqual(["kiss_1","s_touch_1"]);
  });

  it("puts opposite contacts on opposite sides and uses the TV listener's right vector", async () => {
    const { a, f, frame, warm } = stage();
    await warm();
    a._lastCam = "helmet";
    a.vehicleImpact(hit(2, 8, 300), .45, car(12));
    const first = f.shots.at(-1);
    expect(first.pan.pan.value).toBeLessThan(-.6);
    expect(first.pan.target).toBe(a.impactBus);
    frame(null, .5);
    a.vehicleImpact(hit(2, 8, 4300, -.86), .45, car(12));
    expect(f.shots.at(-1).pan.pan.value).toBeGreaterThan(.6);
    expect(f.shots.at(-1).level.gain.value).toBeGreaterThan(first.level.gain.value);
    frame(null, .45);
    a._lastCam = "tv";
    a.setListenerPose(-30, 1, 0, 0, 0, -1);
    a.vehicleImpact(hit(1, 12), .6, car(12));
    expect(f.shots.at(-1).pan.pan.value).toBeGreaterThan(.6);
    const [, , , pan, , dry] = a.impact.mock.calls.at(-1);
    expect(pan).toBe(f.shots.at(-1).pan.pan.value);
    expect(dry).toBeLessThan(.1);
    expect(dry).toBeGreaterThan(0);
  });

  it("never fetches before activation or replays an old event when the first bank arrives", async () => {
    let resolve;
    const fetch = vi.fn(() => new Promise(done => { resolve = done; }));
    const { a, f, started, frame } = stage({ fetch });
    frame();
    expect(fetch).not.toHaveBeenCalled();
    a.trackside.unlocked = true;
    frame();
    a.vehicleImpact(hit(1, 11), .5, car(3));
    expect(a.impact).toHaveBeenCalledWith(.5, 1, 11, -.95*.85, null, 1);
    resolve({ ok: true, arrayBuffer: async () => ({ key: "strike", byteLength: CONTACTS.strike.bytes }) });
    await f.banks.jobs.get("strike").result;
    expect(started).toEqual([]);
    a.setMix({ master: 0 });
    expect(f.banks).toBeNull();
  });

  it("stops the rolling voice on stale frames, camera jumps and replay resets", async () => {
    const { a, f, ctx, frame, warm } = stage();
    await warm();
    f.world([wall(2)]);
    a.setListenerPose(0, 1, 0, 0, 0, 1);
    for (const clear of [() => f.watch(ctx.currentTime+.22), () => a.setListenerPose(0, 1, 40, 0, 0, 1),
      () => a.setScene("replay"), () => a.resetMotion(true)]) {
      for (let j = 0; j < 21; j++) frame(car(19));
      const loop = f.loop;
      expect(loop).toBeTruthy();
      clear();
      expect(loop.source.stop).toHaveBeenCalledOnce();
      expect(f.loop).toBeNull();
    }
  });

  it("keeps a cold impact on the procedural path and retries failed banks only after backoff", async () => {
    const fetch = vi.fn(async () => ({ ok: false, status: 503 }));
    const { a, f, frame, warm, started } = stage({ fetch });
    await warm();
    expect(fetch).toHaveBeenCalledTimes(8);
    for (let i = 0; i < 30; ++i) frame(null, .3);
    expect(fetch).toHaveBeenCalledTimes(8);
    a.vehicleImpact(hit(2, 10), .6, car(35));
    expect(a.impact).toHaveBeenCalledWith(.6, 2, 10, -.95*.85, null, 1);
    frame(null, 31);
    expect(fetch).toHaveBeenCalledTimes(9);
    await Promise.all([...f.banks.jobs.values()].map(j => j.result));
    expect(f.banks.failures).toBe(9);
    expect(started).toEqual([]);
  });

  it("rejects remote knock-ons, keeps opposite impacts and caps overlapping takes", async () => {
    const { a, f, frame, warm, started } = stage();
    await warm();
    a.vehicleImpact({ ...hit(1, 11), flags: 16 }, .6, car(35));
    expect(a.impact).not.toHaveBeenCalled();
    a.vehicleImpact(hit(1, 11), .6, car(35));
    const first = f.shots[0];
    a.vehicleImpact(hit(1, 11, 5300, -.9), .6, car(35));
    expect(started).toEqual(["s_armco_1", "s_armco_2"]);
    for (let i = 0; i < 8; ++i) {
      frame(null, .14);
      a.vehicleImpact(hit(9, 12), .55, car(30), car(30));
    }
    expect(first.source.stop).toHaveBeenCalledOnce();
    expect(f.shots).toHaveLength(6);
  });

  it("lets a shower of metal debris ring out before the next clatter", async () => {
    const { a, frame, warm, started } = stage();
    await warm();
    // Successive onBounce intervals from a glancing GP Armco collision.
    for (const dt of [.024, .165, .163, .192, .219, .189, .160]) {
      frame(null, dt);
      a.debrisBounce(.52, 1, .7);
    }
    expect(started).toEqual(["s_bolts_1", "s_bolts_2", "s_bolts_1"]);
    frame(null, .16);
    a.debrisBounce(.43, 0, -.44);
    expect(started.at(-1)).toBe("s_wheelbounce_1");
  });

  it.each([[48000, true], [96000, false], [96000, true]])("caps decoding at %i Hz with compact mode %s and no stereo panner", async (sampleRate, compact) => {
    const { a, f, frame, warm, received, started } = stage({ sampleRate, compact, mono: true });
    await warm();
    expect(f.banks.bytes).toBeLessThanOrEqual(f.banks.limit);
    for (let i = 0; i < 30; i++) frame(null, .5);
    expect(received.length).toBeLessThan(Object.keys(CONTACTS).length);
    if (sampleRate === 48000) expect(received).toEqual(["strike", "duel", "rub", "pieces"]);
    expect(received.length).toBe(new Set(received).size);
    a.vehicleImpact(hit(1, 11), .5, car(3));
    expect(started).toEqual(["s_armco_1"]);
    expect(f.shots[0].cut.target).toBe(a.impactBus);
  });
});
