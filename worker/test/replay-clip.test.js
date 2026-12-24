import { describe, expect, it } from "vitest";
import { CLIP_SEC, ClipRecorder, clipName, pickType } from "../public/js/replay-clip.js";

const pen = new Proxy({}, { get: (o, k) => (k in o ? o[k] : k === "createLinearGradient" ? () => ({ addColorStop() {} }) : () => {}), set: (o, k, v) => { o[k] = v; return true; } });
const track = () => ({ stopped: false, stop() { this.stopped = true; } });
function setup() {
  const tracks = [track()], stream = { addTrack: (t) => tracks.push(t), getTracks: () => tracks }, told = [];
  class Recorder {
    constructor(s, o) { this.state = "inactive"; Object.assign(this, { s, o }); Recorder.last = this; }
    start() { this.state = "recording"; }
    stop() { this.state = "inactive"; this.ondataavailable({ data: new Blob(["film"]) }); this.onstop(); }
  }
  let time = 0;
  const clip = new ClipRecorder({ width: 1920, height: 1200 }, (text, file) => told.push([text, file]), { Recorder, now: () => time, type: "video/mp4", canvas: { captureStream: () => stream, getContext: () => pen } });
  return { clip, told, tracks, Recorder, to: (ms) => { time = ms; } };
}

describe("a clip of a replay", () => {
  it("ends by itself after ten seconds and hands over one file", () => {
    const { clip, told, tracks, to } = setup();
    expect(clip.start({ circuit: "Wagon Point" })).toBe(true);
    for (let ms = 0; ms <= CLIP_SEC * 1000 + 40; ms += 40) { to(ms); clip.frame({ lapMs: ms, speed: 200 }); }
    expect(clip.recording).toBe(false);
    const [text, file] = told.at(-1);
    expect(text).toMatch(/^Clip saved: apex-wagon-point\.mp4/); expect(file.name).toBe("apex-wagon-point.mp4");
    expect(told.filter(([t]) => /left$/.test(t))).toHaveLength(CLIP_SEC + 1); // the words change once a second, not once a picture
    expect(tracks.every((t) => t.stopped)).toBe(true);
  });
  it("throws away what was cut off and gives the sound back", () => {
    const { clip, told, tracks } = setup(), wires = [], tap = { stream: { getAudioTracks: () => [track()] } };
    const sound = { context: { createMediaStreamDestination: () => tap }, connect: (n) => wires.push(n), disconnect: (n) => wires.splice(wires.indexOf(n), 1) };
    clip.start({ circuit: "x" }, sound);
    expect(wires).toEqual([tap]); expect(tracks).toHaveLength(2);
    clip.stop();
    expect(told.at(-1)).toEqual(["", null]); expect(wires).toEqual([]); expect(clip.recording).toBe(false);
  });
  it("prefers a file that phones can play, and does without a recorder", () => {
    expect(pickType((t) => /mp4|webm/.test(t))).toMatch(/^video\/mp4/);
    expect(pickType((t) => /vp8/.test(t))).toBe("video/webm;codecs=vp8,opus");
    expect(pickType(() => false)).toBeNull();
    expect(clipName("Château d'If!", "video/webm")).toBe("apex-ch-teau-d-if.webm");
    expect(new ClipRecorder({}, () => {}, { Recorder: null, type: null }).start({})).toBe(false);
  });
});
