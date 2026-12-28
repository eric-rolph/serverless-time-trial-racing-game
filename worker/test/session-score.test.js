import { describe, it, expect, vi } from "vitest";
import { SessionScore } from "../public/js/session-score.js";
import { EngineAudio } from "../public/js/audio.js";
import { Aftermath } from "../public/js/aftermath.js";
import { Music } from "../public/js/music.js";

describe("Music at the circuit", () => {
  it.each([
    ["race control", a => { a.out.red = "Accident"; }],
    ["stewards", a => { a.out.solemn = true; }],
    ["result", a => { a.out.end = "Stopped"; }],
    ["spectator", a => { a.hurtPeople = 1; }],
    ["rival", a => { a.worstRival = 3; }],
    ["driver", a => { a.you = { rank: 3 }; }],
    ["unresponsive", a => { a.you = { rank: 1, blows: 1, awake: false }; }],
    ...["carried", "unconscious", "lost"].map(kind => [kind, (_, m) => { m.kind = kind; }]),
  ])("stays quiet through every view after %s", (_, report) => {
    const score = new SessionScore(), after = new Aftermath(), medical = {};
    after.setShown(false);
    expect(score.cue("menu", after)).toBe("menu");
    report(after, medical);
    expect(score.cue("pause", after, medical)).toBe("incident");
    // UI state can clear or replay can seek while viewing the same run.
    const cleared = new Aftermath();
    for (const view of ["replay", "pause", "results", "drive", "menu", "replay"]) {
      expect(score.cue(view, cleared)).toBe("incident");
      expect(score.cue(view, cleared, null, false, 0, true)).toBe("incident");
    }
    score.reset();
    expect(score.cue("menu", cleared)).toBe("menu");
  });

  it("separates a race, lights and technical analysis from a finish film", () => {
    const score = new SessionScore(), a = new Aftermath();
    expect(score.cue("results",a)).toBe("drive"); // invalid, practice or timeout
    expect(score.cue("replay",a,null,false,0,true)).toBe("drive");
    score.finish(false);
    for (const v of ["menu","grid","results","pause"]) expect(score.cue(v,a)).toBe(v);
    expect(score.cue("grid",a,null,false,3500)).toBe("drive");
    expect(score.cue("pause",a,null,false,1)).toBe("drive");
    expect(score.cue("drive",a)).toBe("drive");
    expect(score.cue("replay",a)).toBe("drive");
    expect(score.cue("replay",a,null,false,0,true)).toBe("results");
    expect(score.cue("results",a,{quiet:true})).toBe("incident");
    expect(score.cue("pause",a,null,true)).toBe("incident");
    expect(score.cue("results",a)).toBe("results");
  });

  it("updates the score on the same view and when audio finishes loading late", () => {
    const sound = new EngineAudio(), scene = vi.fn();
    sound.onScene(scene);
    sound.setScene("pause", "pause");
    expect(sound._menuLevel()).toBeGreaterThan(0);
    sound.setScene("pause", "incident");
    sound.setScene("pause", "incident");
    expect(scene).toHaveBeenCalledTimes(3);
    expect(sound._menuLevel()).toBe(0);
    const player = new Music({}, {});
    const heard = [];
    sound.onScene((view, cue) => heard.push(player.setScene(cue)));
    sound.setScene("replay", "incident");
    sound.setScene("results", "incident");
    player.setOn(false); player.setOn(true);
    expect(player.scene).toBe("incident");
    expect(heard).toEqual([false, false, false]);
    sound.setScene("menu", "menu");
    expect(heard.at(-1)).toBe(true);
  });
});
