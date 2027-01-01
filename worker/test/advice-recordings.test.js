import { it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { AdviceRecordings } from "../public/js/advice-recordings.js";
import { ADVICE } from "../public/js/advice-catalog.js";
import { RaceEngineerDirector } from "../public/js/race-engineer.js";
import { VoiceClips } from "../public/js/voice-clips.js";
import { PitLaneManager } from "../public/js/pit-lane.js";
import { gapReport, seconds } from "../public/js/radio-report.js";

const pit = { totalLaps: 18, lapsRemaining: 10, pitLossSec: 20.3, rejoinPos: 8 };
const tyres = { frontTireTemp: 85, rearTireTemp: 81, compound: "M" };
const timing = items => items.split(" ").map(id => "v_timing_" + id);

async function rig(compact = false) {
  const requests = [], saved = [], heard = new Set();
  const decoder = { sampleRate: 16000, async decodeAudioData({ key }) {
    const length = Math.round(ADVICE[key].frames / 3);
    const samples = new Float32Array(length).fill(.1);
    return { key, sampleRate: 16000, length, duration: length / 16000,
      numberOfChannels: ADVICE[key].channels, getChannelData: i => { expect(i).toBe(0); return samples; } };
  } };
  const advice = new AdviceRecordings({ compact, decoder, get: async url => {
    requests.push(url);
    const key = url.split("/").at(-1).split(".")[0];
    const file = readFileSync(new URL("../public" + url, import.meta.url));
    return { ok: true, arrayBuffer: async () => ({ key, byteLength: file.length }) };
  } });
  const ctx = { currentTime: 1, state: "running", sampleRate: 96000,
    createBuffer: (_, n, rate) => {
      const a = new Float32Array(n);
      return { duration: n / rate, getChannelData: () => a };
    } };
  const audio = { ctx, audible: true, scene: "grid", mix: { master: 1, engineer: 1 },
    stopRadioVoice: vi.fn(), playRadioVoiceBuffer: (buffer, opts) => { saved.push(opts); return true; } };
  const library = { select: ev => ev?.code === "stay_out" ?
    { id: "v_strategy_plan_off_b", buffer: {}, duration: 1 } : null };
  const voice = new VoiceClips(library, advice).connect(audio);
  voice.session(true);
  voice.setMode("full");
  expect(requests).toHaveLength(0);
  voice.unlock();
  await Promise.all([...advice.banks.jobs.values()].map(j => j.result));
  const d = new RaceEngineerDirector({ enabled: true, voiceEnabled: false });
  const record = ev => {
    expect(ev).toBeTruthy();
    const sound = voice.select(ev);
    if (sound?.buffer) for (const id of sound.words ?? [sound.id]) heard.add(id);
    return sound;
  };
  return { advice, audio, voice, d, requests, record, heard, saved };
}

function stop(hold, busy, error = 0, lateral = 0) {
  const d = new RaceEngineerDirector({ enabled: true, voiceEnabled: false });
  const car = { pos: [error, 0, -4 + lateral], speed: 0, damage: 0, partFlags: 0 };
  const lane = { base: [0, 0, 0], th0: [1, 0, 0], playerBox: { along: 0, zOff: -4 },
    limitInAlong: -42, limitOutAlong: 40, speedLimitMps: 22.22 };
  let answer;
  const manager = new PitLaneManager(lane, { serviceEnabled: true,
    onServiceComplete(s) { answer = d.notifyPitComplete(s, 40, busy); } });
  manager.project = () => ({ along: error, zOff: -4 + lateral, inPitZone: true, onPitAsphalt: true });
  const duration = manager.step(0, car).serviceDuration;
  for (let frame = 0; frame < 500 && !answer; ++frame) {
    const s = manager.step(1 / 60, car, null, hold > 0 && frame / 60 < duration - .30 + hold);
    if (!answer) d.update(10 + frame / 60, { inPit: true, unsafeReleaseHold: s.unsafeReleaseHold });
  }
  return answer;
}

it("selects all 124 additional recordings through the director, keeping the previous routes separate", async () => {
  const { advice, d, record, heard } = await rig();
  expect(advice.banks.bytes).toBeLessThan(22 * 1048576);
  expect(advice.banks.failures + advice.banks.evictions).toBe(0);
  let t = 0;
  const query = (topic, ctx) => record(d.query(topic, ctx, t += 6));
  for (const gapAheadSec of [.1, 1, ...Array.from({ length: 20 }, (_, i) => i + 1.1), 30, 40, 50, 60, 61])
    query("gap", { playerPos: 2, gapAheadSec });
  query("gap", { playerPos: 1 });
  query("gap", { playerPos: 1, gapBehindSec: 4 });
  for (const dir of [-1, 0, 1]) {
    d.strategy.reset();
    d.recordLapGap(1, 4, 4, "A", "B"); d.recordLapGap(2, 4 + dir, 4 + dir, "A", "B");
    query("gap", { playerPos: 2, gapAheadSec: 4 + dir, aheadId: "A" });
    query("gap", { playerPos: 2, gapBehindSec: 4 + dir, behindId: "B" });
  }
  const close = { rejoinAheadCode: "A", rejoinAheadGapSec: .4 };
  for (const more of [{}, { totalLaps: 3 }, { pitLossSec: NaN }, { inPit: true }, { inPit: true }, close,
    { ...close, rejoinBehindCode: "B", rejoinBehindGapSec: .5 }]) query("pit", { ...pit, ...more });
  for (const more of [{ frontTireTemp: 101 }, { frontTireTemp: 96 }, { frontTireTemp: 75 }, { frontTireTemp: 66 },
    { rearTireTemp: 64 }, { frontTireTemp: 64, rearTireTemp: 62 }, { tireWear: .97 }, { tireWear: .71 },
    { flatSpot: .21 }, { flatSpot: .61 }]) query("tires", { ...tyres, ...more });
  const hot = { tireTempFL: 112, tireTempFR: 113, tireTempRL: 111, tireTempRR: 115 };
  for (const side of Object.keys(hot)) {
    const all = { tireTempFL: 86, tireTempFR: 86, tireTempRL: 86, tireTempRR: 86 };
    query("tires", { ...tyres, ...all, [side]: 118 });
  }
  query("tires", { ...tyres, ...hot });
  query("box", { box: false });
  query("box", { box: false });
  record(stop(0, false, 2)); record(stop(0, false, .8)); record(stop(1, true));
  for (let i = 0; i < 5; i++) {
    record(stop(1, false)); record(stop(0, false));
    d.reset();
    record(d.update(1, { unsafeReleaseHold: true }));
    record(d.notifySector(0, 3, 35));
    for (const code of ["final_lap", "yellow_ahead", "three_wide", "clear_both"])
      record(d.submitSpotterEvent({ code, message: code }, t += 10));
    for (const code of ["vsc", "safety_car", "red_flag"]) {
      record(d.raceControl(code, { active: true, phase: code === "red_flag" ? "red" : "racing",
        sc: { on: code === "safety_car" }, vsc: { active: true } }, code, t += 10));
    }
  }
  for (const k of [1, 2, 4, 8, 12, 15]) {
    d.reset(); record(d.notifyWheelLoss(k << 10, 20));
  }
  d.reset();
  record(d.notifyPitSpeeding(90, 10, 80));
  record(d.emit("jump_start", "Jump start", 3, 20));
  for (let i = 0; i < 2; i++)
    record(d.emitExternal("Stop " + i, "pit-crew", 3, 30 + 10*i,
      { code: "pit_in", words: i ? ["v_chief_nose"] : null }));
  const drive = (extra, warm = false) => {
    d.reset();
    if (warm) d.update(1, { speed: 20, frontTireTemp: 64, rearTireTemp: 61 });
    for (let j = 0; j < 23; ++j) {
      const ev = d.update(31 + j / 4, { inRace: true, speed: 40, raceElapsedSec: 40, ...extra });
      if (ev) { record(ev); return; }
    }
    throw Error("No event " + JSON.stringify(extra));
  };
  for (let n = 0; n < 3; n++) {
    drive({ damage: .49, canRepair: true });
    drive({ rivalLockupAhead: true, rivalLockupCode: "TOM" });
    drive({ behindCode: "LEO", gapBehindSec: .32 });
    drive({ aheadCode: "ZED", gapAheadSec: .63, nextDrsM: 130 });
  }
  drive({ aheadCode: "ZED", gapAheadSec: .63, drsEligible: true });
  drive({ vscActive: true, neutral: true, totalLaps: 10, lapsRemaining: 5, tireWear: .55, canRepair: true, pitWindowSec: 5 });
  drive({ playerPos: 1, gapBehindSec: 2.4 });
  drive({ rearTireTemp: 118 });
  drive({ frontTireTemp: 84, rearTireTemp: 86 }, true);
  drive({ tireTempFL: 80, tireTempFR: 81, tireTempRL: 86, tireTempRR: 83 }, true);
  for (const place of [1, 1, 2, 3, 4]) {
    d.reset();
    d.takeFlag(place, 100);
    const tel = { inRace: true, playerPos: place, speed: 40, gapBehindSec: 31, ersSoc: 1, raceElapsedSec: 112 };
    for (let i = 0; i < 32; i++) expect(d.update(100 + i / 10, tel)).toBeNull();
    const call = record(d.update(103.3, tel));
    expect(call.id).toMatch(place === 1 ? /^v_stint_win_[bc]$/ : place <= 3 ? /^v_stint_top_three$/ : /^v_stint_finish$/);
    d.takeFlag(place, 105);
    for (let i = 0; i < 45; i++) expect(d.update(105 + i / 10, tel)).toBeNull();
    expect(d.notifySector(0, 3, 122)).toBeNull();
  }
  const catalog = JSON.parse(readFileSync(new URL("../public/listen/catalog.json", import.meta.url)));
  const routed = catalog.filter(r => r.route === "advice");
  for (const row of routed)
    expect(ADVICE[row.raceBank].clips[row.id]).toEqual([row.raceStart, row.raceFrames]);
  expect(routed).toHaveLength(124);
  // Cover whole phrases while both banks are warm and the individual number
  // fallback heard before they arrive. These use the same telemetry.
  for (let n = 1; n < 40; n++) if (n % 10) {
    const call = query("gap", { playerPos: 2, gapAheadSec: n / 10 });
    expect(call.words).toContain("v_tenths_" + String(n).padStart(2, "0"));
  }
  for (let t = 68; t <= 108; t++) {
    const call = query("tires", { ...tyres, frontTireTemp: t, rearTireTemp: 176 - t });
    expect(call.words).toEqual(["v_timing_tfront", "v_temperature_" + t, "v_timing_trear", "v_temperature_" + (176 - t)]);
  }
  advice.banks.cache.delete("intervals");
  advice.banks.cache.delete("temperatures");
  for (const gapAheadSec of [.1, 1.1, 2.1, 3.1]) query("gap", { playerPos: 2, gapAheadSec });
  for (const frontTireTemp of [75, 81, 96, 101]) query("tires", { ...tyres, frontTireTemp });
  expect([...advice.banks.cuts.keys()].filter(k => !heard.has(k))).toEqual([]);
  expect(heard.delete("v_strategy_plan_off_b")).toBe(true); // already deployed in the original order bank
  expect(heard.size).toBe(124 + 36 + 41);
});

it("drops late or unsafe congratulations and keeps immediate safety messages", async () => {
  const { d } = await rig();
  const tel = { inRace: true, playerPos: 1, speed: 62, gapBehindSec: 9, raceElapsedSec: 120, ersSoc: .98 };
  for (const interrupt of ["finishUnsafe", "neutral", "inPit", "scActive", "vscActive", "mute", "pause", "red", "hold", "late"]) {
    d.reset();
    d.takeFlag(1, 10);
    if (interrupt === "mute") { d.setMuted(true); d.setMuted(false); }
    else if (interrupt === "pause") { d.setStill(true); d.setStill(false); }
    else if (interrupt === "red") d.takeFlag(0, 11);
    else if (interrupt === "hold") expect(d.update(11, { ...tel, unsafeReleaseHold: true })?.category).toBe("unsafe_hold");
    else if (interrupt !== "late") expect(d.update(11, { ...tel, [interrupt]: true })).toBeNull();
    expect(d.update(interrupt === "late" ? 16 : 13.4, tel)).toBeNull();
    expect(d.update(19, tel)).toBeNull();
  }
  d.reset();
  d.takeFlag(0, 100);
  expect(d.update(103.6, tel)).toBeNull();
  d.reset();
  expect(d.notifySector(0, 3, 110)?.category).toBe("purple_sector");
});

it("rounds the displayed interval, identifies only the measured rival, and never utters half an answer", async () => {
  const { d, advice, record } = await rig();
  const ctx = { playerPos: 2, gapAheadSec: 1.29, gapBehindSec: 2.31, aheadId: "C" };
  d.recordLapGap(1, 4, 4, "B", "C"); d.recordLapGap(2, 2, 7, "B", "C");
  const ev = d.query("gap", ctx, 10);
  expect(ev.message).toContain("1.3");
  expect(record(ev).words).toEqual(["v_timing_gap_front", "v_tenths_13", "v_timing_gap_rear", "v_tenths_23", "v_timing_unit_s"]);
  advice.banks.cache.delete("intervals");
  expect(record(ev).words).toEqual(timing("gap_front n1 unit_pt n3 gap_rear n2 unit_pt n3 unit_s"));
  expect(gapReport({ ...ctx, gapBehindSec: NaN }, d.getGapTrend())).toEqual(timing("gap_front n1 unit_pt n3 unit_s"));
  expect(gapReport({ ...ctx, drsActive: true }, d.getGapTrend())).toBeNull();
  expect(seconds("gap_rear", .01, true)).toBeNull();
  expect(seconds("gap_rear", 1.96, true)).toEqual(timing("gap_rear n2 unit_s"));
  expect(seconds("gap_rear", 1, true)).toEqual(timing("gap_rear unit_a"));
  advice.banks.cache.delete("values");
  expect(record(ev)).toBeNull();
});

it("reads the real service hold time and distinguishes late, lateral and still-busy exits", () => {
  expect(stop(1, false).line).toBe("release");
  expect(stop(1, true).words).toEqual(["v_strategy_pit_exit_busy"]);
  expect(stop(0, false).line).toBe("mark");
  expect(stop(0, false, 2).words).toEqual(["v_strategy_mark_long"]);
  expect(stop(0, false, -2).words[0]).toBe("v_timing_time_stop");
  expect(stop(0, false, 0, 2).words[0]).toBe("v_timing_time_stop");
});

it("keeps per-wheel thermal advice in agreement with the caption and withholds a premature push", async () => {
  const { d, record } = await rig();
  const temps = { ...tyres, frontTireTemp: 101, tireTempFL: 116, tireTempFR: 86, tireTempRL: 84, tireTempRR: 84 };
  const ev = d.query("tires", temps, 30);
  expect(ev.message).toContain("left front too hot");
  expect(record(ev).id).toBe("v_tyre_engineer_fl_hot");
  const dual = d.query("tires", { ...temps, tireTempRR: 118 }, 41);
  expect(dual.message).toContain("left front and right rear too hot");
  expect(record(dual)).toBeNull();
  d.reset();
  const cold = { ...temps, speed: 30, tireTempFL: 50, raceElapsedSec: 40 };
  expect(d.update(1, cold)).toBeNull();
  expect(d.update(2, cold)).toBeNull();
  expect(d.update(3, { ...cold, tireTempFL: 81 }).code).toBe("tires_ready");
});

it("starts the matching corner warning, cancels it in the lane and avoids an unsafe warm-up call", async () => {
  const { voice, audio, saved } = await rig();
  const d = new RaceEngineerDirector({ enabled: true, voiceEnabled: true, audio, voiceClips: voice, ttsEndpoint: "" });
  const tel = { speed: 49, raceElapsedSec: 23, tireTempFL: 88, tireTempFR: 73, tireTempRL: 119.56, tireTempRR: 101.72 };
  try {
    for (let i = 0; i < 100; ++i) d.update(21 + i / 50, tel);
    expect(saved.map(s => s.recording)).toEqual(["v_tyre_engineer_rl_hot"]);
    audio.stopRadioVoice.mockClear();
    d.update(23, { ...tel, inPit: true });
    expect(audio.stopRadioVoice).toHaveBeenCalledTimes(1);
    d.reset();
    d.update(60, { ...tel, tireTempRL: 60 });
    const ready = { ...tel, tireTempFR: 86, tireTempRL: 84, tireTempRR: 87 };
    expect(d.update(62, ready)?.code).toBe("tires_ready");
    expect(saved.at(-1).recording).toBe("v_tyre_engineer_working");
    audio.stopRadioVoice.mockClear();
    d.update(62.2, { ...ready, neutral: true });
    expect(audio.stopRadioVoice).toHaveBeenCalledTimes(1);
  } finally { d.cancelSpeech(); }
});

it("releases optional memory on mute, limits compact devices and never speaks in text mode", async () => {
  const { advice, audio, voice, requests } = await rig(true);
  expect(requests).toEqual(["/advice/values.mp3", "/advice/readouts.mp3", "/advice/lane.mp3"]);
  expect(advice.banks.bytes).toBeLessThanOrEqual(11 * 1048576);
  audio.muted = true; voice.sync();
  expect(advice.banks).toBeNull();
  audio.muted = false; voice.setMode("text");
  expect(advice.banks).toBeNull();
  voice.setMode("spotter");
  expect(advice.banks).toBeNull();
});

it.each(["wheel", "box", "lane"])("cancels a spoken pit forecast on %s", async cause => {
  const { voice, audio, saved } = await rig();
  const d = new RaceEngineerDirector({ enabled: true, voiceEnabled: true, audio, voiceClips: voice, ttsEndpoint: "" });
  try {
    d.query("pit", pit, 10);
    expect(saved.at(-1)?.recording).toBe("v_timing_pit_cost");
    audio.ctx.currentTime += .5;
    if (cause === "wheel") {
      d.notifyWheelLoss(1 << 10, 10.5);
      expect(saved.at(-1).recording).toBe("v_immediate_lost_front_r");
    } else if (cause === "box") {
      d.query("box", { canRepair: true, box: false }, 10.5);
      expect(saved.at(-1).recording).toBe("v_strategy_plan_off_b");
    } else d.update(10.5, { inPit: true });
    expect(audio.stopRadioVoice).toHaveBeenCalled();
  } finally { d.cancelSpeech(); }
});
