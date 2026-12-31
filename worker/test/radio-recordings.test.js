import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { AIRaceManager } from "../public/js/ai-race.js";
import { RaceEngineerDirector } from "../public/js/race-engineer.js";
import { VoiceClips, cueFor } from "../public/js/voice-clips.js";
import { RadioRecordings, recordedCaption, recordedSpeaker, radioRole } from "../public/js/radio-recordings.js";
import { RADIO } from "../public/js/radio-catalog.js";
import { AdviceRecordings } from "../public/js/advice-recordings.js";
import { ADVICE } from "../public/js/advice-catalog.js";
import { EngineAudio } from "../public/js/audio.js";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const race = () => ({ active: true, phase: "racing", vsc: { active: false }, sc: { on: false } });

function rig(sampleRate = 48000) {
  const ctx = {
    state: "running", currentTime: 1, sampleRate,
    createBuffer: (_n, length) => ({ length, getChannelData: () => new Float32Array(length) }),
    decodeAudioData: async ({ key }) => ({ key, numberOfChannels: RADIO[key].channels, duration: RADIO[key].frames / 48000,
      length: Math.round(RADIO[key].frames * sampleRate / 48000) }),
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
  const warm = async (inRace = true, mode = "full") => {
    audio.scene = "grid";
    voiceClips.setMode(mode);
    voiceClips.session(inRace);
    voiceClips.unlock();
    await Promise.all(Array.from(library.banks.jobs.values(), job => job.result));
  };
  const spot = (code, t = 10) => e.submitSpotterEvent({ code, message: code }, t);
  return { audio, e, voiceClips, library, takes, cues, clicks, ducks, get, warm, spot };
}

describe("recorded race radio", () => {
  it.each([false, true])("keeps both three-wide takes in rotation with warmed advice, compact=%s", async compact => {
    const { warm, voiceClips, audio } = rig();
    const advice = voiceClips.advice = new AdviceRecordings({
      compact,
      decoder: { sampleRate: 16000, async decodeAudioData({ key }) {
        const length = Math.round(ADVICE[key].frames / 3);
        return { numberOfChannels: ADVICE[key].channels, sampleRate: 16000, length, duration: length / 16000 };
      } },
      get: async url => {
        const key = url.split("/").at(-1).split(".")[0];
        return { ok: true, arrayBuffer: async () => ({ key, byteLength: ADVICE[key].bytes }) };
      },
    });
    await warm();
    await Promise.all([...advice.banks.jobs.values()].map(j => j.result));
    const pick = () => voiceClips.select({ source: "spotter", code: "three_wide" }).id;
    const first = "v_rapid_both", second = "v_rapid_both2", other = "v_pitwall_three_short";
    expect([pick(), pick(), pick(), pick()]).toEqual(compact ?
      [first, second, first, second] : [first, other, second, other]);
    const four = ev => Array.from({ length: 4 }, () => voiceClips.select(ev).id);
    expect(four({ category: "race_control", code: "red_flag" })).toEqual(compact ?
      ["v_rapid_red", "v_control_red", "v_rapid_red", "v_control_red"] :
      ["v_rapid_red", "v_pitwall_red_short", "v_control_red", "v_immediate_red_stop"]);
    expect(four({ category: "final_lap", code: "final_lap" })).toEqual(compact ?
      ["v_incident_final_lap_2", "v_incident_final_lap_3", "v_incident_final_lap_2", "v_incident_final_lap_3"] :
      ["v_incident_final_lap_2", "v_spotter_final_lap", "v_incident_final_lap_3", "v_stint_last_safe"]);
    audio.score = "incident";
    expect([pick(), pick()]).toEqual([first, second]);
  });

  it("does not rotate in brake-point advice without a measured later onset", async () => {
    const { warm, voiceClips, e } = rig();
    await warm();
    const tel = { speed: 36, frontLockEvent: true, frontTireTemp: 82, rearTireTemp: 82 };
    for (const t of [15, 155, 295]) {
      const event = e.update(t, { ...tel, brakedLater: t === 295 });
      expect(event?.code).toBe("player_lockup");
      expect(event.line).toBe(t === 295 ? "front_lock_late" : "");
      const take = voiceClips.select(event);
      expect(take.id).toBe(t === 295
        ? "v_tyre_engineer_front_lock_b" : "v_tyre_engineer_front_lock");
      if (t !== 295) {
        expect(recordedCaption(take.id)).toEqual({ source: "engineer", text: "Front lock. Ease off." });
        expect(take.duration).toBeLessThan(1.5);
      }
      e.cancelSpeech();
    }
  });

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
        "pit_in final_lap slipstream purple_1 purple_2 purple_3 track_record player_lockup front_lock_late tires_ready front_hot rear_hot ers_full clean_air").split(" ")) {
      for (let i = 0; i < 4; i++) hit.add(voiceClips.select({ category: "race_control", code }).id);
    }
    for (const line of ["box_soft", "box_medium", "box_hard", "box_wet"]) {
      hit.add(voiceClips.select({ category: "query_box", code: "pit_confirm", line }).id);
    }
    hit.add(voiceClips.select({ category: "query_box", code: "stay_out" }).id);
    for (let i = 1; i <= 8; i++) hit.add(voiceClips.select({ category: "grid_briefing", code: "grid_" + i }).id);
    expect(hit).toEqual(ids);
  });

  it("keeps the same two roles across flags, traffic, strategy and complete grid briefings", async () => {
    const { voiceClips, e, takes, warm } = rig();
    await warm();
    for (let i = 1; i <= 8; i++) {
      e.reset();
      const ev = e.emitExternal("Grid " + i + ". Watch Mora.", "engineer", 2, 10, { category: "grid_briefing", code: "grid_" + i });
      expect(ev.message).toContain("Watch Mora");
      expect(takes.at(-1).id).toBe("v_grid_" + i);
      expect(recordedSpeaker(takes.at(-1).id)).toBe("Engineer");
    }
    for (const code of ["grid_0", "grid_9", "grid_1.5", "constructor"])
      expect(voiceClips.select({ category: "grid_briefing", code })).toBeNull();
    expect(voiceClips.select({ category: "race_control", code: "grid_1" })).toBeNull();
    for (const id of ["v_rapid_left", "v_pitwall_still_left", "v_control_red", "v_immediate_virtual", "v_incident_blue_ahead"])
      expect(recordedSpeaker(id)).toBe("Spotter");
    for (const id of ["v_chief_release", "v_strategy_box_soft", "v_engineer_radio_check", "v_timing_tfront", "v_spotter_final_lap"])
      expect(recordedSpeaker(id)).toBe("Engineer");
    e.cancelSpeech();
  });

  it("plays the briefing once while the countdown idles the car and cancels it on pause", async () => {
    const { e, warm, audio, takes } = rig();
    await warm();
    audio.still = true;
    audio.setStill = vi.fn(value => { audio.still = value; });
    e.setStill(true);
    audio.stopRadioVoice.mockClear();
    e.briefGrid("P4. Watch the lights.", "grid_4", 3500, 1);
    const order = e.query("box", { box: true, repairSec: 0, nextCompound: "S" }, 1.2);
    expect(order.boxConfirmed).toBe(true);
    expect(order.message).toBeTruthy();
    expect(takes.map(c => c.id)).toEqual(["v_grid_4"]);
    expect(audio.still && e.still).toBe(true);
    expect(takes[0].preview).toBe(true);
    e.setStill(true, true);
    expect(audio.stopRadioVoice).not.toHaveBeenCalled();
    e.setStill(true);
    expect(audio.stopRadioVoice).toHaveBeenCalledOnce();
    expect(e.boxConfirmed).toBe(true);
    e.setStill(true, true);
    expect(e.still).toBe(true);
    expect(takes).toHaveLength(1);
    for (let i = 1; i <= 8; i++) expect(RADIO.v_engineer_1.clips["v_grid_" + i][1] / 48000).toBeLessThan(2.3);
  });

  it.each(["spotter", "text", "off"])("does not open audio for a grid call in %s mode", async mode => {
    const { e, warm, audio, takes, voiceClips } = rig();
    await warm();
    voiceClips.setMode(mode);
    audio.still = true;
    e.setStill(true);
    e.briefGrid("P3. Watch the lights.", "grid_3", 3500, 1);
    expect(e.still && audio.still).toBe(true);
    expect(takes).toEqual([]);
  });

  it.each([["grid", 1500], ["grid", 0], ["replay", 4000], ["pause", 4000]])(
    "keeps a late or inactive briefing on screen without opening the radio in %s at %i ms", async (scene, ms) => {
      const { e, warm, audio, takes } = rig();
      await warm();
      audio.scene = scene;
      audio.still = true;
      e.setStill(true);
      expect(e.briefGrid("P2. Watch the lights.", "grid_2", ms, 1).message).toBe("P2. Watch the lights.");
      expect(e.still && audio.still).toBe(true);
      expect(takes).toEqual([]);
    });

  it.each([false, true])("an accepted VSC replaces the overlap caption and sound together, warm=%s", async hot => {
    const { e, warm, spot, takes, cues, voiceClips } = rig();
    if (hot) await warm();
    else voiceClips.setMode("full");
    spot("car_left", 10);
    const raceState = race();
    raceState.vsc.active = true;
    const ev = e.raceControl("vsc", raceState, "Virtual safety car.", 10.2);
    expect(ev).toMatchObject({ interrupt: true, code: "vsc", message: "Virtual safety car." });
    expect(radioRole(ev)).toBe("Spotter");
    if (hot) expect(takes.at(-1).recording).toBe("v_control_vsc_on");
    else expect(cues).toHaveLength(2);
    e.reset();
    expect(e.emitExternal("Car retired", "race-control", 4, 30)).toMatchObject({ interrupt: false });
    e.cancelSpeech();
  });

  it("a single wheel-loss edge interrupts a pit order with a danger tone even without advice", async () => {
    const { e, warm, takes, cues, ducks, audio } = rig();
    await warm();
    expect(cueFor("wheel_lost")).toBe("danger");
    e.query("box", { box: true, repairSec: 0, nextCompound: "S" }, 6);
    expect(takes.at(-1).id).toBe("v_strategy_box_soft");
    const ev = e.notifyWheelLoss(1 << 11, 6.1);
    expect(ev).toMatchObject({ interrupt: true, message: "Lost the left front wheel. Stop the car." });
    expect(radioRole(ev)).toBe("Engineer");
    expect(audio.stopRadioVoice).toHaveBeenCalled();
    expect(ducks.at(-1)).toBe(false);
    expect(cues).toHaveLength(1);
    e.setStill(true);
    expect(e.notifyWheelLoss(1 << 12, 7)).toBeNull();
  });

  it("never hands an unmapped or cold line to a system voice, including after failure or cancellation", async () => {
    const { voiceClips: v, library, audio, takes, cues, ducks } = rig();
    const synth = { getVoices: vi.fn(() => []), speak: vi.fn(), cancel: vi.fn() };
    vi.stubGlobal("window", { speechSynthesis: synth });
    vi.stubGlobal("SpeechSynthesisUtterance", class {});
    const fetchImpl = vi.fn(), e = new RaceEngineerDirector({ audio, enabled: true, voiceEnabled: true, voiceClips: v, fetchImpl });
    v.setMode("full");
    v.unlock();
    e.emitExternal("A named rival has retired.", "engineer", 1, 1);
    e.notifyPitSpeeding(94, 3, 60);
    expect(cues).toHaveLength(1);
    await Promise.all([...library.banks.jobs.values()].map(j => j.result));
    expect(takes).toEqual([]);
    expect(ducks).toEqual([]);
    expect(e.speaking).toBe(false);
    e.cancelSpeech();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(synth.speak).not.toHaveBeenCalled();
    expect(synth.cancel).not.toHaveBeenCalled();
  });

  it("keeps the speaker and caption with the take that started, including the rotated leader line", async () => {
    const { e, warm, takes } = rig();
    const captions = [], heard = id => captions.push(recordedCaption(id));
    await warm();
    for (const line of ["box_soft", "box_medium", "box_hard", "box_wet", "stay_out"]) {
      const ev = { code: line === "stay_out" ? line : "pit_confirm", category: "query_box", line };
      expect(e.speakCue("Box", 3, ev, heard)).toBe(true);
    }
    for (let i = 0; i < 2; i++) {
      takes.at(-1).onEnded();
      expect(e.speakCue("Leader", 1, { code: "clean_air" }, heard)).toBe(true);
    }
    takes.at(-1).onEnded();
    expect(captions.map(c => c.source)).toEqual([...Array(5).fill("pit-wall"), "engineer", "engineer"]);
    expect(captions.map(c => c.text)).toEqual([
      "Box this lap. We're fitting softs.",
      "Box this lap. Mediums going on.",
      "Box this lap. We're going to hards.",
      "Box for full wets.",
      "Understood. We're staying out.",
      "You've got clean air. Look after the tyres.",
      "We're clear out front. Keep it tidy.",
    ]);
    expect(recordedCaption("v_rapid_left")).toBeNull();
    expect(recordedCaption("constructor")).toBeNull();
  });

  it("preserves the live caption for unavailable, failed, muted and text-only transmissions", async () => {
    const { e, warm, voiceClips, audio } = rig();
    const ev = { category: "query_box", code: "pit_confirm", line: "box_medium" };
    const heard = vi.fn();
    e.speakCue("Box", 3, ev, heard);
    await warm();
    e.cancelSpeech();
    audio.playRadioVoiceBuffer = vi.fn(() => false);
    expect(e.speakCue("Box", 3, ev, heard)).toBe(false);
    expect(audio.playRadioVoiceBuffer).toHaveBeenCalledOnce();
    audio.mix.engineer = 0;
    e.speakCue("Box", 3, ev, heard);
    audio.mix.engineer = 1;
    for (const mode of ["text", "off"]) {
      voiceClips.setMode(mode);
      e.speakCue("Box", 3, ev, heard);
    }
    expect(audio.playRadioVoiceBuffer).toHaveBeenCalledOnce();
    expect(heard).not.toHaveBeenCalled();
  });

  it("uses the actual next tyres in practice and replaces changed orders without a second tone", async () => {
    const { e, warm, spot, takes, clicks, cues, ducks } = rig();
    await warm(false);
    const tyres = ["S", "M", "H", "W"];
    tyres.forEach((nextCompound, i) => {
      const ev = e.query("box", { box: true, nextCompound, repairSec: 0 }, 10 + i / 10);
      expect(ev.code).toBe("pit_confirm");
      expect(ev.boxConfirmed).toBe(true);
    });
    e.query("box", { box: false }, 10.4);
    expect(takes.map(t => t.id)).toEqual(["v_strategy_box_soft", "v_strategy_box_medium",
      "v_strategy_box_hard", "v_strategy_box_wet", "v_strategy_plan_off_b"]);
    takes[0].onEnded();
    takes[3].onError();
    expect(ducks).not.toContain(false);
    expect(e.speaking).toBe(true);
    spot("car_left", 10.5);
    expect(takes.at(-1).id).toBe("v_rapid_left");
    e.query("box", { box: true, nextCompound: "S", repairSec: 0 }, 10.6);
    expect(takes).toHaveLength(6);
    takes.at(-1).onEnded();
    expect(ducks.at(-1)).toBe(false);
    expect([...clicks, ...cues]).toEqual([]);
  });

  it("keeps exact repair captions and never guesses a planned tyre from an incomplete order", async () => {
    const { e, warm, takes } = rig();
    const words = [];
    vi.stubGlobal("window", { speechSynthesis: { getVoices: () => [], speak: u => words.push(u), cancel() {} } });
    vi.stubGlobal("SpeechSynthesisUtterance", class { constructor(text) { this.text = text; } });
    await warm();
    const request = (overrides, t) => e.query("box", { box: true, nextCompound: "H", repairSec: 0, ...overrides }, t);
    request({}, 1);
    expect(request({ repairSec: 2.75 }, 1.1).message).toMatch(/hards.*bodywork repair.*2\.75 seconds/i);
    request({ nextCompound: "I" }, 1.2);
    request({ nextCompound: undefined, compound: "M" }, 1.3);
    request({ repairSec: undefined }, 1.4);
    request({ wingSwapActive: true }, 1.5);
    expect(words).toEqual([]);
    expect(takes.map(t => t.id)).toEqual(["v_strategy_box_hard"]);
    expect(e.speaking).toBe(false);
  });

  it("stops an obsolete order even when a replacement cannot be spoken offline", async () => {
    const { e, warm, takes, ducks } = rig();
    await warm();
    const order = { box: true, nextCompound: "H", repairSec: 0 };
    e.query("box", order, 1);
    e.query("box", { ...order, repairSec: 2.4 }, 1.1);
    expect(e.speaking).toBe(false);
    e.query("box", order, 2);
    e.update(2.1, { inPit: true });
    expect(e.speaking).toBe(false);
    e.query("box", order, 3);
    e.setBoxConfirmed(false);
    expect(e.speaking).toBe(false);
    expect(takes).toHaveLength(3);
    expect(ducks.at(-1)).toBe(false);
  });

  it("requires three continuous seconds of clear running and cuts stale lead calls", async () => {
    const { e, warm, takes } = rig();
    await warm();
    const ahead = { inRace: true, raceElapsedSec: 55, speed: 65, playerPos: 1, gapBehindSec: 2.2 };
    const run = (start, count) => {
      for (let i = 0; i < count; i++) e.update(start + i * .25, ahead);
    };
    e.checkTraffic({ blueFlagAhead: true });
    run(0, 16);
    e.checkTraffic({});
    run(4, 10);
    e.update(6.5, { ...ahead, inPit: true });
    run(7, 11);
    expect(takes).toHaveLength(0);
    e.update(10, ahead);
    expect(takes[0].id).toBe("v_stint_leader");
    e.checkTraffic({ slipstreamTow: true });
    expect(e.speaking).toBe(false);
    for (const loss of [{ playerPos: 2 }, { gapBehindSec: 1.8 }, { neutral: true }, { inPit: true }]) {
      e.reset();
      run(0, 13);
      expect(e.speaking).toBe(true);
      e.update(3.1, { ...ahead, ...loss });
      expect(e.speaking).toBe(false);
    }
    expect(takes[1].id).toBe("v_stint_leader_b");
  });

  it.each([44100, 48000, 88200, 96000])("protects critical banks without an offline decoder at %i Hz", async rate => {
    vi.stubGlobal("OfflineAudioContext", undefined);
    const { warm, voiceClips, library, get } = rig(rate);
    await warm(true, "spotter");
    const banks = library.banks;
    expect(banks.cache.has("v_strategy")).toBe(false);
    expect(voiceClips.select({ category: "query_box", code: "stay_out" })).toBe(false);
    voiceClips.setMode("full");
    await Promise.all([...banks.jobs.values()].map(j => j.result));
    expect(banks.bytes).toBeLessThanOrEqual(32 * 1024 * 1024);
    expect(banks.evictions).toBe(0);
    expect(banks.failures).toBe(0);
    const full = rate <= 48000;
    if (full) expect(banks.cache.size).toBe(Object.keys(RADIO).length);
    expect(banks.cache.has("v_strategy")).toBe(full);
    expect(Boolean(voiceClips.select({ category: "query_box", code: "stay_out" }))).toBe(full);
    expect(voiceClips.select({ category: "race_control", code: "stay_out" })).toBeNull();
    voiceClips.sync();
    expect(banks.jobs.size).toBe(0);
    expect(get.mock.calls.length).toBe(banks.cache.size);
    for (const key of ["v_rapid", "v_pitwall_1", "v_control_2", "v_incident_2", "v_incident_3"]) {
      expect(banks.cache.has(key)).toBe(true);
    }
  });

  it.each([44100, 48000, 88200, 96000])("keeps all radio cuts within budget on a %i Hz output", async rate => {
    const decodes = vi.fn(), create = vi.fn();
    vi.stubGlobal("OfflineAudioContext", class {
      constructor(channels, length, hz) { this.sampleRate = hz; create(channels, length, hz); }
      async decodeAudioData({ key }) {
        decodes(key);
        return { key, sampleRate: this.sampleRate, numberOfChannels: RADIO[key].channels, length: RADIO[key].frames,
          duration: RADIO[key].frames / this.sampleRate };
      }
    });
    const { audio, e, voiceClips, library, warm, takes, get } = rig(rate);
    voiceClips.setMode("full");
    expect(create).not.toHaveBeenCalled();
    await warm(true, "spotter");
    expect(library.banks.cache.has("v_strategy")).toBe(false);
    voiceClips.setMode("full");
    const banks = library.banks;
    await Promise.all([...banks.jobs.values()].map(j => j.result));
    expect(banks.ctx).toBe(audio.ctx);
    expect(banks.cache.size).toBe(Object.keys(RADIO).length);
    expect(banks.bytes).toBeLessThanOrEqual(32 * 1024 * 1024);
    expect(banks.failures + banks.evictions).toBe(0);
    expect(create).toHaveBeenCalledTimes(rate > 48000 ? 1 : 0);
    expect(decodes).toHaveBeenCalledTimes(rate > 48000 ? banks.cache.size : 0);
    if (rate > 48000) expect(banks.bytes).toBe(Object.values(RADIO).reduce((n, bank) => n + bank.frames * bank.channels * 4, 0));
    const [start, count] = RADIO.v_strategy.clips.v_strategy_box_hard;
    e.query("box", { box: true, nextCompound: "H", canRepair: true, repairSec: 0 }, 30);
    expect(takes).toHaveLength(1);
    expect(takes[0]).toMatchObject({ id: "v_strategy_box_hard", offset: start / 48000, duration: count / 48000 });
    e.cancelSpeech();
    voiceClips.sync();
    expect(get).toHaveBeenCalledTimes(banks.cache.size);
    audio.ctx.state = "closed";
    voiceClips.sync();
    expect(banks.closed).toBe(true);
    expect(banks.bytes).toBe(0);
    audio.ctx = rig(44100).audio.ctx;
    voiceClips.sync();
    await Promise.all([...library.banks.jobs.values()].map(j => j.result));
    expect(library.banks.ctx).toBe(audio.ctx);
    expect(library.banks.cache.size).toBe(Object.keys(RADIO).length);
    expect(create).toHaveBeenCalledTimes(rate > 48000 ? 1 : 0);
  });

  it("falls back to the live rate when offline contexts are refused", async () => {
    vi.stubGlobal("OfflineAudioContext", class {
      constructor() { throw Error("unavailable"); }
    });
    const { warm, voiceClips, library } = rig(96000);
    await warm();
    expect(library.banks.cache.has("v_rapid")).toBe(true);
    expect(library.banks.cache.has("v_strategy")).toBe(false);
    expect(voiceClips.select({ category: "query_box", code: "stay_out" })).toBeNull();
    expect(library.banks.failures + library.banks.evictions).toBe(0);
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
    expect(voiceClips.select({ category: "unsafe_hold", code: "unsafe_hold" })).toEqual({ tone: "unsafe_hold" });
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
    const stop = e.notifyPitComplete({ stoppedSeconds: 3.74, nextCompound: "W" }, 13);
    expect(takes.map(x => x.id)).toEqual(["v_rapid_left", "v_pitwall_pit_traffic"]);
    expect(stop.message).toMatch(/3\.7 seconds.*wet/i);
    e.reset(); expect(e.notifyPitSpeeding(96, 50, 60).message).toMatch(/96.*60/);
    e.reset(); expect(e.emit("jump_start", "Two second penalty.", 3, 70).message).toContain("Two second");
    e.reset();
    const box = e.query("box", { canRepair: true, repairSec: 3.2, nextCompound: "M", wingSwapActive: true, box: true }, 90);
    expect(box.message).toMatch(/wing|repair/i);
    expect(words).toEqual([]);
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

  it("keeps the selected recording ID on the path to the mixer", async () => {
    const { warm, e, takes, spot } = rig();
    await warm();
    e.query("box", { box: true, nextCompound: "S", canRepair: true, repairSec: 0 }, 30);
    spot("car_left", 30.05);
    expect(takes.map(c => c.recording)).toEqual(["v_strategy_box_soft", "v_rapid_left"]);
    e.cancelSpeech();
  });

  it("keeps the radio presence adjustment on its five takes, even with back-to-back calls", () => {
    const a = Object.create(EngineAudio.prototype);
    a._built = true;
    a.still = false;
    a.radioVoiceBus = {};
    a.radioPresence = { setValueAtTime: vi.fn() };
    a.ctx = { state: "running", currentTime: 10, createBufferSource() {
      return { start() {}, stop() {}, connect() {}, disconnect() {} };
    } };
    const selected = new Set(["v_strategy_box_soft", "v_strategy_box_medium", "v_stint_leader",
      "v_stint_leader_b", "v_engineer_deploy_ready"]);
    const other = Object.values(RADIO).flatMap(b => Object.keys(b.clips)).filter(id => !selected.has(id));
    const calls = [...other, ...selected, "v_stint_first_quick", "v_stint_leader", "v_tyre_engineer_front_lock",
      "v_strategy_box_medium", undefined]; // dynamic speech
    for (const recording of calls) {
      a.ctx.currentTime += .01;
      expect(a.playRadioVoiceBuffer({ duration: 2 }, { recording })).toBe(true);
      expect(a.radioPresence.setValueAtTime).toHaveBeenLastCalledWith(selected.has(recording) ? 4.3 : 1.8, a.ctx.currentTime);
    }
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
