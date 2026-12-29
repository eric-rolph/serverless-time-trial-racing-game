import { afterEach, describe, expect, it, vi } from "vitest";
import { RecordedScore } from "../public/js/recorded-score.js";
import { SessionScore } from "../public/js/session-score.js";
import { Aftermath } from "../public/js/aftermath.js";

afterEach(() => vi.unstubAllGlobals());

function rig({ sampleRate = 48000, read, decode, wet = false } = {}) {
  const source = [];
  const param = () => ({ value: 0, cancelAndHoldAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() });
  const node = () => ({ connect(next) { return next; }, disconnect: vi.fn() });
  const ctx = {
    currentTime: 2, sampleRate,
    createGain: () => ({ ...node(), gain: param() }),
    createBiquadFilter: () => ({ ...node(), frequency: param(), Q: param() }),
    createBufferSource() {
      const s = { ...node(), start: vi.fn(), stop: vi.fn() };
      source.push(s);
      return s;
    },
    decodeAudioData: vi.fn(decode ?? (async path => ({ path, duration: 30 }))),
  };
  const synth = { setScene: vi.fn() }, ended = vi.fn();
  const load = vi.fn(read ?? (async path => ({ ok: true, arrayBuffer: async () => path })));
  const player = new RecordedScore(ctx, {}, synth, { read: load, ended, wet });
  const cue = async (scene, enabled) => {
    player.setScene(scene, enabled);
    await player.serial;
  };
  return { player, ctx, cue, source, load, ended, synth };
}

describe("the original score", () => {
  it("starts one restrained wet loop on the first menu and keeps it through setup", async () => {
    const { cue, load, player, source } = rig({ wet: true });
    await cue("menu", false);
    expect(load).not.toHaveBeenCalled();
    await cue("menu");
    const voice = player.voice;
    expect(voice.path).toBe("/score/rain.mp3");
    expect(voice.source.loop).toBe(true);
    expect(voice.gain.gain.linearRampToValueAtTime).toHaveBeenCalledWith(.68, 2.34);
    for (const scene of ["setup", "circuits", "briefing", "menu"]) {
      await cue(scene);
      expect(player.voice).toBe(voice);
    }
    expect(load).toHaveBeenCalledTimes(1);
    expect(source).toHaveLength(1);
    await cue("credits");
    expect(player.voice.path).toBe("/score/credits.mp3");
    await cue("drive");
    expect(player.voice).toBeNull();
    for (const scene of ["victory", "results", "retirement"]) {
      await cue(scene);
      expect(player.voice.path).toBe(scene === "results" ? "/score/classified.mp3" : "/score/win.mp3");
    }
  });

  it("keeps a wet menu distinct from a finished film and resumes only a healthy film", async () => {
    const { player, ctx, load } = rig({ wet: true });
    const score = new SessionScore(), after = new Aftermath();
    const enter = async (scene, replay = false) => {
      player.setScene(scene, true, score.run, replay);
      await player.serial;
    };
    await enter("setup");
    expect(player.voice.path).toBe("/score/rain.mp3");
    ctx.currentTime += 5;
    for (const scene of [score.cue("grid", after, null, false, 1), "drive", "replay"]) {
      await enter(scene);
      expect(player.voice).toBeNull();
      expect(player.film).toBeNull();
    }
    expect(load).toHaveBeenCalledTimes(1);
    score.finish(false);
    const film = (rate, tv = true) => score.cue("replay", after, null, false, 0, false,
      score.cinematic({ playing: true, rate }, tv, true));
    await enter(film(1), true);
    expect(player.voice.path).toBe("/score/rain.mp3");
    expect(player.voice.source.start).toHaveBeenCalledWith(7, 0);
    ctx.currentTime += 4;
    await enter(film(.5), true);
    expect(player.voice).toBeNull();
    await enter(film(1, false), true);
    ctx.currentTime += 8;
    await enter(film(1), true);
    expect(player.voice.source.start).toHaveBeenCalledWith(19, 4);
    expect(load).toHaveBeenCalledTimes(2);
    after.out.red = true;
    await enter(film(1), true);
    expect(player.voice).toBeNull();
    expect(player.film).toBeNull();
  });

  it("cannot revive a pending wet loop after mute or an incident", async () => {
    for (const incident of [false, true]) {
      let release;
      const { player, load, source } = rig({ wet: true, read: () => new Promise(r => { release = r; }) });
      player.setScene("menu");
      await Promise.resolve();
      player.setScene("setup");
      expect(load).toHaveBeenCalledTimes(1);
      expect(load.mock.calls[0][0]).toBe("/score/rain.mp3");
      player.setScene(incident ? "incident" : "menu", incident);
      expect(load.mock.calls[0][1].signal.aborted).toBe(true);
      release({ ok: true, arrayBuffer: async () => "late" });
      await player.serial;
      expect(source).toHaveLength(0);
      expect(player.playing).toBe(false);
    }
  });

  it("starts once and lets one loop change colour between menu, setup and briefing", async () => {
    const { player, cue, source, load, ended } = rig();
    await cue("menu", false);
    expect(load).not.toHaveBeenCalled();
    await cue("menu");
    expect(source[0].buffer.path).toBe("/score/opening.mp3");
    expect(source[0].loop).toBe(false);
    source[0].onended();
    await player.serial;
    expect(source[1].loop).toBe(true);
    expect(source[1].buffer.path).toBe("/score/grid.mp3");
    const voice = player.voice;
    for (const scene of ["setup", "circuits", "briefing", "menu"]) {
      await cue(scene);
      expect(player.voice).toBe(voice);
    }
    expect(voice.tone.frequency.linearRampToValueAtTime).toHaveBeenCalledWith(840, 2.44);
    expect(load).toHaveBeenCalledTimes(2);
    expect(voice.source.stop).not.toHaveBeenCalled();
    expect(ended).not.toHaveBeenCalled();
  });

  it("schedules the menu under the fading theme and silences both on the first light", async () => {
    vi.useFakeTimers();
    try {
      const { player, source, ctx, load, cue } = rig();
      await cue("menu");
      ctx.currentTime = 28;
      await vi.advanceTimersByTimeAsync(26000);
      await player.serial;
      expect(source[1].start).toHaveBeenCalledWith(30.65, 0);
      expect(source[0].stop).not.toHaveBeenCalled();
      await cue("drive");
      for (const voice of source) {
        expect(voice.stop.mock.calls[0][0]).toBeLessThan(28.03);
        voice.onended();
      }
      await vi.advanceTimersByTimeAsync(60000);
      expect(load).toHaveBeenCalledTimes(2);
      expect(player.playing).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it("retains one pending loop download when a driver moves through the menus", async () => {
    let release;
    const { player, load, source } = rig({ read: () => new Promise(r => { release = r; }) });
    player.setScene("setup");
    await Promise.resolve();
    player.setScene("circuits");
    player.setScene("menu");
    player.setScene("briefing");
    release({ ok: true, arrayBuffer: async () => "loop" });
    await player.serial;
    expect(load).toHaveBeenCalledTimes(1);
    expect(source).toHaveLength(1);
    expect(player.voice.tone.frequency.value).toBe(840);
    expect(player.voice.gain.gain.linearRampToValueAtTime).toHaveBeenCalledWith(.34, 2.34);
  });

  it("aborts a slow menu response and ignores it even if the fetch completes during a red flag", async () => {
    let release;
    const { player, ctx, source, load, synth } = rig({ read: () => new Promise(r => { release = r; }) });
    player.setScene("menu");
    await Promise.resolve();
    expect(load).toHaveBeenCalledTimes(1);
    player.setScene("incident");
    expect(load.mock.calls[0][1].signal.aborted).toBe(true);
    release({ ok: true, arrayBuffer: async () => 1 });
    await player.serial;
    expect(player.playing).toBe(false);
    expect(source).toHaveLength(0);
    expect(ctx.decodeAudioData).not.toHaveBeenCalled();
    expect(synth.setScene).toHaveBeenLastCalledWith("drive");
  });

  it("cancels playback on a scene change during decode and after scheduling a win", async () => {
    let done, started;
    const decoding = new Promise(r => { started = r; });
    const { player, source, ctx, load, cue } = rig({ decode: () => new Promise(r => { started(); done = r; }) });
    player.setScene("victory");
    await decoding;
    player.setScene("drive");
    done({ duration: 34 });
    await player.serial;
    expect(source).toHaveLength(0);
    ctx.decodeAudioData.mockResolvedValue({ duration: 34 });
    await cue("victory");
    expect(source[0].start).toHaveBeenCalledWith(2.68, 0);
    await cue("incident");
    expect(source[0].stop.mock.calls[0][0]).toBeLessThan(2.03);
    source[0].onended();
    for (const scene of ["drive", "incident", "replay", "unrecognised"]) await cue(scene);
    expect(load).toHaveBeenCalledTimes(2);
    expect(player.playing).toBe(false);
  });

  it("distinguishes a win, classification and retirement and never loops the podium", async () => {
    const score = new SessionScore(), after = new Aftermath();
    const { cue, player, source, ended } = rig();
    for (const [won, out, path, offset] of [[true, false, "win", 0], [false, false, "classified", 0], [false, true, "win", 24.86]]) {
      score.finish(won, out);
      await cue(score.cue("results", after));
      const s = source.at(-1);
      expect(s.buffer.path).toBe("/score/" + path + ".mp3");
      expect(s.loop).toBe(false);
      expect(s.start.mock.calls[0][1]).toBe(offset);
      s.onended();
      expect(player.playing).toBe(false);
      await cue(score.cue("results", after));
      expect(player.playing).toBe(false);
    }
    expect(ended).toHaveBeenCalledTimes(3);
    expect(source).toHaveLength(3);
  });

  it("reserves cinematic music for a known, finished, healthy local race in automatic TV", () => {
    const score = new SessionScore(), after = new Aftermath();
    const rv = { playing: true, rate: 1 };
    const film = (v = rv, tv = true, auto = true) => score.cue("replay", after, null, false, 0, false, score.cinematic(v, tv, auto));
    expect(film()).toBe("drive");
    score.finish(false);
    expect(film()).toBe("cinema");
    for (const extra of [{ playing: false }, { rate: .5 }, { rate: 2 }, { incident: {} }, { review: {} }])
      expect(film({ ...rv, ...extra })).toBe("drive");
    expect(film(rv, false)).toBe("drive");
    expect(film(rv, true, false)).toBe("drive");
    score.finish(false, true);
    expect(film()).toBe("drive");
    score.finish(true);
    after.worstRival = 3;
    expect(film()).toBe("incident");
    expect(score.cue("results", after)).toBe("incident");
    score.reset();
    expect(score.outcome).toBeNull();
  });

  it("does not replay a finish after inspecting footage or switching audio off", async () => {
    const { player, source, ctx } = rig();
    async function enter(scene, enabled = true, run = 1) {
      player.setScene(scene, enabled, run);
      await player.serial;
    }
    await enter("victory");
    ctx.currentTime += .2;
    await enter("drive");
    await enter("victory"); // the cancelled source was still waiting to start
    expect(source).toHaveLength(2);
    ctx.currentTime += .9;
    await enter("drive");
    await enter("victory");
    await enter("victory", false);
    await enter("victory");
    expect(source).toHaveLength(2);
    expect(player.playing).toBe(false);
    await enter("victory", true, 2);
    expect(source).toHaveLength(3);
    source[2].onended();
    await enter("victory", false, 2);
    await enter("victory", true, 2);
    expect(source).toHaveLength(3);
  });

  it("resumes at the heard sample after a technical view, discards the buffer on exit or injury", async () => {
    const { ctx, player, load, source } = rig();
    player.setScene("cinema", true, 3, true);
    await player.serial;
    ctx.currentTime += 8;
    for (let i = 1; i <= 4; i++) {
      player.setScene("drive", true, 3, true);
      expect(player.playing).toBe(false);
      ctx.currentTime += .3;
      player.setScene("cinema", true, 3, true);
      expect(source.at(-1).start.mock.calls[0][1]).toBeCloseTo(i * 8 % 30);
      ctx.currentTime += 8;
    }
    expect(load).toHaveBeenCalledTimes(1);
    player.setScene("drive", true, 3, true);
    expect(player.film.buffer).toBeTruthy();
    player.setScene("drive", true, 3, false);
    expect(player.film).toBeNull();
    player.setScene("cinema", true, 3, true);
    await player.serial;
    expect(load).toHaveBeenCalledTimes(2);
    player.setScene("incident", true, 3, true);
    expect(player.film).toBeNull();
    expect(player.playing).toBe(false);
  });

  it("respects local, rival and practice retirements without music on a void race", () => {
    const s = new SessionScore();
    for (const [practice, reason, winner, mine, expected] of [
      [false, "Retirement", 0, false, "retirement"],
      [false, "Retirement", 1, false, "results"],
      [false, "Retirement", -1, true, "retirement"],
      [false, "Finish", 1, false, "victory"],
      [true, "Retirement", 0, false, "retirement"],
      [true, "Finish", 1, true, "retirement"],
      [true, "Finish", 0, false, "results"],
      [true, "Time limit", -1, false, null],
    ]) {
      s.reset();
      s.classify({ practice, result: { reason, winner }, world: { out: practice ? [mine, false] : [false, mine] }, seat: practice ? 0 : 1 });
      expect(s.outcome).toBe(expected);
    }
    s.reset();
    s.classify();
    s.classify({ phase: "void", result: { winner: 0, reason: "Finish" }, seat: 0 });
    expect(s.outcome).toBeNull();
  });

  it("uses the original synth on fetch failure, never for a technical replay", async () => {
    const { cue, source, load, synth } = rig({ read: async () => ({ ok: false }) });
    for (const [scene, arrangement] of [["menu","menu"],["victory","results"],["grid","grid"],["pause","pause"],["cinema","replay"],["replay","drive"]]) {
      await cue(scene);
      expect(synth.setScene).toHaveBeenLastCalledWith(arrangement);
    }
    expect(load).toHaveBeenCalledTimes(3);
    expect(source).toHaveLength(0);
  });

  it("ends the vocal selection after one pass and falls back silently if that track is missing", async () => {
    const { cue, source, ended } = rig();
    await cue("credits");
    expect(source[0].buffer.path).toBe("/score/credits.mp3");
    expect(source[0].loop).toBe(false);
    source[0].onended();
    expect(ended).toHaveBeenCalledWith(false);

    const missing = rig({ read: async () => ({ ok: false }) });
    await missing.cue("credits");
    expect(missing.synth.setScene).toHaveBeenLastCalledWith("drive");
    expect(missing.ended).toHaveBeenCalledWith(true);
  });

  it("never reopens the score on a late vocal callback after a session starts", async () => {
    const { cue, source, ended, player } = rig();
    await cue("credits");
    await cue("drive");
    expect(source[0].stop).toHaveBeenCalledOnce();
    source[0].onended();
    expect(ended).not.toHaveBeenCalled();
    expect(player.playing).toBe(false);
  });

  it.each([44100, 96000])("keeps the loop at its edited rate on a %i Hz device", async sampleRate => {
    const decodeAudioData = vi.fn(async path => ({ path, duration: 30 }));
    vi.stubGlobal("OfflineAudioContext", class {
      constructor(channel, length, rate) {
        expect([channel, length, rate]).toEqual([2, 1, 48000]);
        this.decodeAudioData = decodeAudioData;
      }
    });
    const { cue, ctx, source } = rig({ sampleRate });
    await cue("cinema");
    expect(source[0].buffer.path).toBe("/score/noon.mp3");
    expect(source[0].loop).toBe(true);
    expect(ctx.decodeAudioData).not.toHaveBeenCalled();
    expect(decodeAudioData).toHaveBeenCalledTimes(1);
  });
});
