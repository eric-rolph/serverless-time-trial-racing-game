import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { AIRaceManager } from "../public/js/ai-race.js";
import { RaceEngineerDirector } from "../public/js/race-engineer.js";
import { VoiceClips } from "../public/js/voice-clips.js";
import { RadioRecordings } from "../public/js/radio-recordings.js";
import { RADIO } from "../public/js/radio-catalog.js";
import { EngineAudio } from "../public/js/audio.js";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const race = () => ({ active: true, phase: "racing", vsc: { active: false }, sc: { on: false } });

function rig() {
  const ctx = {
    state: "running", currentTime: 1, sampleRate: 48000,
    createBuffer: (_n, length) => ({ length, getChannelData: () => new Float32Array(length) }),
    decodeAudioData: async ({ key }) => ({ key, numberOfChannels: 2, duration: RADIO[key].frames / 48000, length: RADIO[key].frames }),
  };
  const takes = [], cues = [], clicks = [], ducks = [];
  const get = vi.fn(async url => {
    const key = url.split("/").at(-1).replace(".mp3", "");
    return { ok: true, arrayBuffer: async () => ({ key, byteLength: RADIO[key].bytes }) };
  });
  const audio = {
    audible: true, scene: "menu", mix: { master: 0.8, engineer: 0.85 }, ctx,
    playRadioVoiceBuffer: (buffer, o) => {
      const id = Object.entries(RADIO[buffer.key].clips).find(([, [start, n]]) =>
        start / 48000 === o.offset && n / 48000 === o.duration)?.[0];
      takes.push({ ...o, id });
      return true;
    },
    stopRadioVoice: vi.fn(), playRadioCue: (b, pan) => cues.push(pan),
    playRadioChime: () => clicks.push("chime"), playRadioClick: state => clicks.push(state),
    setRadioDuck: state => ducks.push(state),
  };
  const library = new RadioRecordings({ get });
  const voiceClips = new VoiceClips(library).connect(audio);
  const e = new RaceEngineerDirector({ audio, voiceClips, enabled: true, voiceEnabled: true, ttsEndpoint: "" });
  const warm = async () => {
    audio.scene = "grid";
    voiceClips.setMode("full");
    voiceClips.session(true);
    voiceClips.unlock();
    await Promise.all(Array.from(library.banks.jobs.values(), job => job.result));
  };
  const spot = (code, t = 10) => e.submitSpotterEvent({ code, message: code }, t);
  return { audio, e, voiceClips, library, takes, cues, clicks, ducks, get, warm, spot };
}

describe("recorded race radio", () => {
  it("ships only complete files with distinct in-bounds slices, all reachable through actual event codes", async () => {
    const { voiceClips, library, warm } = rig();
    await warm();
    const ids = new Set();
    for (const [key, bank] of Object.entries(RADIO)) {
      const file = readFileSync(new URL("../public/radio/" + key + ".mp3", import.meta.url));
      expect(file.byteLength).toBe(bank.bytes);
      let last = 0;
      for (const [id, [start, count]] of Object.entries(bank.clips)) {
        expect(start).toBeGreaterThanOrEqual(last);
        last = start + count;
        expect(library.banks.clip(id)?.duration).toBe(count / 48000);
        ids.add(id);
      }
      expect(last).toBeLessThanOrEqual(bank.frames);
    }
    const hit = new Set();
    for (const code of ("car_left car_right three_wide still_left still_right clear_left clear_right clear_both " +
        "yellow_ahead blue_flag blue_flag_player unsafe_hold vsc vsc_end safety_car green_flag red_flag radio_check " +
        "pit_in final_lap slipstream purple_1 purple_2 purple_3 track_record player_lockup tires_ready front_hot rear_hot ers_full").split(" ")) {
      for (let i = 0; i < 4; i++) hit.add(voiceClips.select({ category: "race_control", code }).id);
    }
    expect(hit).toEqual(ids);
  });

  it("waits for a real unlock, obeys mute, replay, text and zero level, and cancels on mode change", async () => {
    const { voiceClips: v, library, get, audio } = rig();
    v.setMode("full");
    expect(get).not.toHaveBeenCalled();
    audio.muted = true;
    v.unlock();
    audio.muted = false;
    audio.mix.engineer = 0; v.sync();
    audio.mix.engineer = 0.8; audio.scene = "replay"; v.sync();
    audio.scene = "drive"; v.setMode("text");
    v.setMode("off");
    audio.ctx.state = "suspended"; v.setMode("spotter");
    expect(get).not.toHaveBeenCalled();
    audio.ctx.state = "running"; audio.scene = "menu"; v.sync();
    expect(get).toHaveBeenCalledOnce();
    expect(get.mock.calls[0][0]).toMatch(/v_rapid\.mp3$/);
    const pending = library.banks.request("v_rapid_left");
    v.setMode("text");
    expect(await pending).toBeNull();
    expect(library.banks).toBeNull();
  });

  it("uses one immediate side tone on a cold start, without a late word or chime", async () => {
    const { e, spot, takes, cues, clicks, voiceClips, library } = rig();
    voiceClips.setMode("full");
    voiceClips.unlock();
    spot("car_left");
    expect(cues).toHaveLength(1);
    expect(cues[0]).toBeLessThan(-0.5);
    await library.banks.warm("v_rapid");
    expect(takes).toHaveLength(0);
    spot("yellow_ahead", 15);
    expect(takes[0].id).toBe("v_rapid_yellow");
    expect(clicks).toEqual([]);
    e.cancelSpeech();
  });

  it("replaces an overlap, cuts stale clear immediately and ignores a late completion", async () => {
    const { e, spot, warm, takes, clicks, cues, ducks } = rig();
    await warm();
    spot("car_right");
    spot("three_wide", 10.2);
    takes[0].onEnded();
    expect(e._speaking).toBe(true);
    expect(ducks).not.toContain(false);
    spot("clear_both", 11);
    e.checkTraffic({ carLeft: true });
    expect(e._speaking).toBe(false);
    spot("car_right", 11.2);
    takes[2].onEnded();
    expect(e._speaking).toBe(true);
    takes[3].onEnded();
    expect(ducks.at(-1)).toBe(false);
    expect(takes.map(x => x.id)).toEqual(["v_rapid_right", "v_rapid_both", "v_rapid_both_clear", "v_rapid_right2"]);
    expect(takes[0].pan).toBeGreaterThan(0.4);
    expect([...clicks, ...cues]).toHaveLength(0);
  });

  it("gives opposite instructions for a blue flag ahead and a blue flag for the driver", async () => {
    const { warm, spot, e, takes, voiceClips } = rig();
    await warm();
    voiceClips.setMode("spotter");
    spot("blue_flag");
    expect(takes[0].id).toBe("v_incident_blue_ahead");
    e.checkTraffic({ blueFlagAhead: false });
    expect(e._speaking).toBe(false);
    spot("blue_flag_player", 45);
    expect(takes[1].id).toBe("v_control_blue");
    takes[1].onEnded();
    e.notifyTrackRecord(80);
    expect(takes).toHaveLength(2);
  });

  it("airs both local yellows that the proximity timer used to reject", async () => {
    const { e, warm, spot, takes } = rig();
    await warm();
    for (const t of [4.31, 15.71]) {
      spot("three_wide", t);
      takes.at(-1).onEnded();
      const ev = spot("yellow_ahead", t + 0.81);
      expect(ev?.code).toBe("yellow_ahead");
      expect(takes.at(-1)).toMatchObject({ id: "v_rapid_yellow", urgent: true });
      takes.at(-1).onEnded();
    }
    expect(e._speaking).toBe(false);
  });

  it("requires a confirmed control transition and supersedes an old flag even at equal priority", async () => {
    const { warm, spot, e, takes } = rig();
    await warm();
    const r = race();
    e.emitExternal("The marshals are here.", "race-control", 3, 1, { code: "red_flag" });
    expect(e.raceControl("red_flag", r, "Red", 5)).toBeNull();
    expect(e.raceControl("vsc", r, "VSC", 6)).toBeNull();
    expect(takes).toHaveLength(0);
    r.vsc.active = true;
    e.raceControl("vsc", r, "Virtual", 10);
    r.vsc.ending = true;
    e.raceControl("vsc_end", r, "Virtual ending", 11);
    expect(e.raceControl("green_flag", r, "Green", 12)).toBeNull();
    r.vsc.active = false;
    e.raceControl("green_flag", r, "Green", 13);
    spot("car_left", 14);
    r.phase = "red";
    e.raceControl("red_flag", r, "Red", 14.1);
    expect(takes.map(x => x.id)).toEqual(["v_control_vsc_on", "v_control_vsc_end", "v_control_green", "v_rapid_left", "v_rapid_red"]);
    e.reset();
    expect(e._speaking).toBe(false);
  });

  it("never substitutes generic speech for a speed limit, stop duration, penalty, or required repair", async () => {
    const { e, warm, spot, takes } = rig();
    const words = [];
    vi.stubGlobal("window", { speechSynthesis: { getVoices: () => [], speak: u => words.push(u.text), cancel() {} } });
    vi.stubGlobal("SpeechSynthesisUtterance", class { constructor(text) { this.text = text; } });
    await warm();
    spot("car_left");
    e.update(10.02, { unsafeReleaseHold: true, inPit: true });
    expect(e.notifyPitComplete({ unsafeReleaseHold: true, stoppedSeconds: 2.5 }, 10.5)).toBeNull();
    e.notifyPitComplete({ stoppedSeconds: 3.74, nextCompound: "W" }, 13);
    expect(takes.map(x => x.id)).toEqual(["v_rapid_left", "v_pitwall_pit_traffic"]);
    expect(words[0]).toMatch(/3\.7 seconds.*wet/i);
    e.reset(); e.notifyPitSpeeding(96, 50, 60);
    e.reset(); e.emit("jump_start", "Two second penalty.", 3, 70);
    e.reset(); e.query("box", { canRepair: true, repairSec: 3.2, nextCompound: "M", wingSwapActive: true, box: true }, 90);
    expect(words[1]).toMatch(/96.*60/);
    expect(words[2]).toContain("Two second");
    expect(words[3]).toMatch(/wing|repair/i);
    e.cancelSpeech();
  });

  it("cancels all modes mid-speech, and a watchdog releases a source that never ends", async () => {
    const { warm, spot, e, ducks } = rig();
    await warm();
    vi.useFakeTimers();
    spot("car_left"); e.setMuted(true);
    expect(e._speaking).toBe(false);
    e.setMuted(false); spot("car_right", 20); e.setStill(true);
    expect(e._speaking).toBe(false);
    e.setStill(false); spot("car_right", 25); e.setVoiceEnabled(false);
    expect(e._speaking).toBe(false);
    e.setVoiceEnabled(true); spot("car_left", 35);
    expect(e._speaking).toBe(true);
    await vi.advanceTimersByTimeAsync(1800);
    expect(e._speaking).toBe(false);
    expect(ducks.filter(v => !v)).toHaveLength(4);
  });

  it("catches a lost rear wing and suppresses 'push' during neutral running", () => {
    const { e } = rig();
    const calls = [];
    e.onRadio = (m, _, ev) => calls.push([ev.category, m]);
    const tel = { inRace: true, speed: 65, ersSoc: 1, neutral: true, raceElapsedSec: 40, frontTireTemp: 45, rearTireTemp: 55 };
    e.update(0, tel);
    tel.frontTireTemp = tel.rearTireTemp = 88;
    for (let i = 1; i < 120; i++) e.update(i / 4, { ...tel, partFlags: i > 70 ? 8 : 0 });
    expect(calls).toHaveLength(1);
    expect(calls[0][1]).toMatch(/rear wing/i);
  });

  it("does not skip a car that comes straight back after a clear", () => {
    const r = Object.create(AIRaceManager.prototype);
    r.active = true; r.phase = "racing"; r.spotterState = {}; r._line = (_k, variants) => variants[0];
    r._gapNote = {}; r._playerSectors = new Float32Array(3); r._spotterEvent = {};
    r._resetSpotter();
    function poll(t, l, rgt) {
      Object.assign(r.spotterState, { carLeft: !!l, carRight: !!rgt, threeWide: !!(l && rgt) });
      r._spotterLeftHold = l; r._spotterRightHold = rgt;
      r._spotterLeftClearHold = l ? 0 : 0.5; r._spotterRightClearHold = rgt ? 0 : 0.5;
      return r.pollSpotterEvent(t)?.code;
    }
    expect(poll(0, 0.12, 0)).toBe("car_left");
    expect(poll(0.8, 0, 0)).toBe("clear_left");
    expect(poll(0.95, 0.12, 0)).toBe("car_left");
    expect(poll(1.1, 0.25, 0.09)).toBe("three_wide");
    r._spotterLeftClearHold = 0.46;
    r._spotterRightClearHold = 0.35;
    Object.assign(r.spotterState, { carLeft: false, carRight: false, threeWide: false });
    expect(r.pollSpotterEvent(1.95)).toBeNull();
    expect(poll(2, 0, 0)).toBe("clear_both");
    expect(poll(2.2, 0, 0.15)).toBe("car_right");
    expect(poll(5.6, 0, 3.55)).toBe("still_right");
    expect(poll(9.5, 0, 7.45)).toBeUndefined();
  });

  it("plays only the selected slice, never re-closes the gate on another preview", () => {
    const made = [], proto = EngineAudio.prototype;
    const a = Object.create(proto);
    a._built = true; a.still = true; a.radioVoiceBus = {};
    a.ctx = { state: "running", currentTime: 40, createBufferSource() {
      const src = { start: vi.fn(), stop: vi.fn(), connect: vi.fn(), disconnect: vi.fn() };
      made.push(src); return src;
    } };
    const x = { duration: 8 }, end = vi.fn();
    const opts = { offset: 2, duration: 1.5, preview: true, onEnded: end };
    expect(a.playRadioVoiceBuffer(x, opts)).toBe(true);
    expect(made[0].start).toHaveBeenCalledWith(40, 2, 1.5);
    const stale = made[0].onended;
    expect(a.playRadioVoiceBuffer(x, { ...opts, duration: 7 })).toBe(false);
    expect(a.playRadioVoiceBuffer(x, opts)).toBe(true);
    stale();
    expect(a._activeRadioVoiceSrc).toBe(made[1]);
    expect(end).not.toHaveBeenCalled();
    made[1].onended();
    expect(end).toHaveBeenCalledOnce();
  });
});
