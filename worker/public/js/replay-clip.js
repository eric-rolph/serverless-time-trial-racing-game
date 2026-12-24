// Ten seconds of a replay as a video file, made in the browser and kept there: nothing is sent anywhere.
// The picture is copied right after the game has drawn it, with the lap time and the speed on top.
import { fmtMs } from "./lap.js";
import { save } from "./challenge.js";

export const CLIP_SEC = 10;
const W = 1280, H = 720, FPS = 30;
// Files that a phone can play and send first
const TYPES = ["video/mp4;codecs=avc1.640028,mp4a.40.2", "video/mp4;codecs=avc1.42E01F,mp4a.40.2", "video/mp4", "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"];
export const pickType = (can = (t) => globalThis.MediaRecorder?.isTypeSupported?.(t)) => TYPES.find((t) => can(t)) ?? null;
export const clipName = (circuit, type) => `apex-${String(circuit || "lap").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}.${/mp4/.test(type) ? "mp4" : "webm"}`;

/** The strip at the lower edge: circuit and lap time on the left, gear, speed and pedals on the right. */
export function drawStrip(c, who, { lapMs = null, speed = 0, unit = "km/h", gear = "", throttle = 0, brake = 0 }) {
  if (!c.shade) {
    c.shade = c.createLinearGradient(0, H - 190, 0, H);
    c.shade.addColorStop(0, "#050a1400"); c.shade.addColorStop(1, "#050a14d9");
  }
  c.fillStyle = c.shade; c.fillRect(0, H - 190, W, 190);
  c.textBaseline = "alphabetic"; c.textAlign = "left";
  c.fillStyle = "#ff4337"; c.fillRect(44, H - 112, 5, 72);
  c.fillStyle = "#fff"; c.font = '700 50px "JetBrains Mono", monospace';
  if (lapMs !== null) c.fillText(fmtMs(lapMs), 64, H - 72);
  c.font = '600 23px "Titillium Web", sans-serif'; c.fillStyle = "#d5e0ee"; c.fillText(who, 66, H - 42);
  c.textAlign = "right";
  c.fillStyle = "#fff"; c.font = 'italic 800 76px Barlow, sans-serif'; c.fillText(String(Math.round(speed)), W - 118, H - 64);
  c.fillStyle = "#d5e0ee"; c.font = '600 22px "Titillium Web", sans-serif'; c.fillText(unit, W - 46, H - 64);
  c.fillStyle = "#59e1d6"; c.font = 'italic 800 76px Barlow, sans-serif'; c.fillText(String(gear), W - 262, H - 64);
  const bar = (y, share, color) => { c.fillStyle = "#ffffff38"; c.fillRect(W - 306, y, 262, 6); c.fillStyle = color; c.fillRect(W - 306, y, 262 * Math.max(0, Math.min(1, share)), 6); };
  bar(H - 50, throttle, "#37d67a"); bar(H - 40, brake, "#ff594f");
}

export class ClipRecorder {
  /** `say(text, file)` tells the page how it goes; `file` is the finished video. */
  constructor(source, say, { Recorder = globalThis.MediaRecorder, now = () => performance.now(), canvas = null, type = pickType() } = {}) {
    Object.assign(this, { source, say, Recorder, now, type, canvas, recording: false, facts: null });
  }
  get able() { return Boolean(this.Recorder && this.type && (this.canvas ?? globalThis.HTMLCanvasElement?.prototype)?.captureStream); }

  /** facts: { circuit, driver, mark: SVG path of the word mark }. `sound` is a node of the game's audio, or null. */
  start(facts, sound = null) {
    if (this.recording || !this.able) return false;
    this.canvas ??= Object.assign(document.createElement("canvas"), { width: W, height: H });
    this.pen = this.canvas.getContext("2d", { alpha: false });
    this.facts = { ...facts };
    this.who = [facts.circuit, facts.driver].filter(Boolean).join("  \u00b7  ");
    this.drawn = -Infinity;
    const stream = this.canvas.captureStream(FPS);
    if (sound) { // the sound as it leaves the mixer
      this.tap = sound.context.createMediaStreamDestination();
      sound.connect(this.tap);
      this.sound = sound;
      for (const t of this.tap.stream.getAudioTracks()) stream.addTrack(t);
    }
    const parts = [], recorder = this.recorder = new this.Recorder(stream, { mimeType: this.type, videoBitsPerSecond: 9e6 });
    recorder.ondataavailable = (e) => { if (e.data?.size) parts.push(e.data); };
    recorder.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      if (this.sound) { this.sound.disconnect(this.tap); this.sound = this.tap = null; }
      const keep = this.keep;
      this.recording = this.keep = false;
      if (!keep || !parts.length) return this.say("", null);
      const name = clipName(facts.circuit, this.type), file = new File(parts, name, { type: this.type.split(";")[0] });
      this.say(`Clip saved: ${name}, ${(file.size / 1048576).toFixed(1)} MB.`, file);
    };
    recorder.onerror = () => this.stop(false);
    this.began = this.now(); this.shown = -1; this.recording = true;
    recorder.start(1000);
    return true;
  }
  /** After every picture of the game while a clip is made. */
  frame(state) {
    if (!this.recording) return;
    const now = this.now();
    if (now - this.drawn < 1000 / FPS - 4) return; // every second picture of a 60 Hz screen
    this.drawn = now;
    const gone = (now - this.began) / 1000, c = this.pen, { width, height } = this.source;
    // The middle of the picture in 16:9, whatever shape the window has
    const cut = Math.min(width / 16, height / 9), w = cut * 16, h = cut * 9;
    c.drawImage(this.source, (width - w) / 2, (height - h) / 2, w, h, 0, 0, W, H);
    drawStrip(c, this.who, state);
    if (this.facts.mark) { c.save(); c.translate(46, 40); c.scale(0.86, 0.86); for (const [path, color] of this.facts.mark) { c.fillStyle = color; c.fill(path, "evenodd"); } c.restore(); }
    const left = Math.max(0, Math.ceil(CLIP_SEC - gone));
    if (left !== this.shown) { this.shown = left; this.say(`Recording, ${left} s left`, null); }
    if (gone >= CLIP_SEC) this.stop(true);
  }
  stop(keep = false) {
    if (!this.recording || this.recorder.state === "inactive") return;
    this.keep = keep;
    this.recorder.stop();
  }
}

/** The button of the replay page. `ask()` gives the facts and the sound when a clip starts. */
export function clipControls(source, ask) {
  const button = document.getElementById("saveClip"), note = document.getElementById("clipNote"), words = document.getElementById("clipWords"), send = document.getElementById("clipSend");
  let timer = 0;
  const clip = new ClipRecorder(source, (text, file) => {
    clearTimeout(timer);
    button.classList.toggle("on", clip.recording);
    button.setAttribute("aria-pressed", String(clip.recording));
    note.hidden = !text; words.textContent = text; send.hidden = true;
    if (!file) return;
    save(file, file.name);
    if (navigator.canShare?.({ files: [file] })) {
      send.hidden = false;
      send.onclick = () => navigator.share({ files: [file], title: "APEX" }).catch(() => {});
    }
    timer = setTimeout(() => { note.hidden = true; }, 12000);
  });
  button.hidden = !clip.able;
  button.onclick = () => {
    if (clip.recording) return clip.stop(clip.now() - clip.began > 1500);
    const mark = [...document.querySelectorAll("#apexMark path")].map((p, i) => [new Path2D(p.getAttribute("d")), i ? "#fff" : "#ff4337"]), { sound, play, ...facts } = ask();
    if (clip.start({ ...facts, mark }, sound)) play?.();
  };
  return clip;
}
