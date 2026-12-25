// "Automatic": first the resolution gives way (frame-budget.js). That helps only while the graphics card is the slow
// part. When the processor is, or when the resolution is at its lowest, this file finds that out from the frames of a
// drive and asks for a simpler picture instead. What it learned is kept for this graphics card and window size.

export const LEVELS = ["high", "medium", "low"];
/** A telephone or tablet: a finger is all there is to point with. */
export function handheld(page = globalThis) {
  try { return page.matchMedia("(hover: none) and (pointer: coarse)").matches; } catch { return false; }
}
/** What somebody starts with whose device has shown nothing yet. A telephone or tablet: the simple picture; a strong one gets real people in the stands (60 MB more). An iPhone does not tell its memory, but its dots. */
export function firstLevel(page = globalThis) {
  if (!handheld(page)) return "high";
  const memory = page.navigator?.deviceMemory;
  return (memory ? memory >= 8 : page.devicePixelRatio >= 3) ? "medium" : "low";
}
/** Dots across for each dot of the screen, for a card that is hardly busy: wires, fences and faces far away become calm. */
const FINE = [1, 1.25, 1.5], IDLE = [0.38, 0.42];
const WINDOW_MS = 6000, LEAST_FRAMES = 90;
const KEY = "sttr-picture-learned", KEPT = 6;

/** Judges a drive. One frame at a time, no allocation. */
export class Judge {
  constructor(targetFps = 60) { this.setTarget(targetFps); }
  setTarget(fps) { this.budget = fps ? 1000 / fps : 0; this.clear(); }
  clear() { this.windows = this.processor = this.card = this.allMs = this.allFrames = this.allGpu = this.allGpuFrames = this.lateWindows = 0; this._begin(); }
  _begin() { this.ms = this.frames = this.late = this.gpuMs = this.gpuFrames = 0; }
  /** Mean time from picture to picture in this drive. */
  get mean() { return this.allFrames ? this.allMs / this.allFrames : 0; }
  /** How much of the time for one picture the card has worked, 0 where nobody knows it. */
  get cardShare() { return this.allGpuFrames > 20 && this.budget ? this.allGpu / this.allGpuFrames / this.budget : 0; }
  /** What was too slow for at least half of the drive: "processor", "card" or null. */
  get cause() {
    const slow = this.processor + this.card;
    return !this.windows || slow * 2 < this.windows ? null : this.processor >= this.card ? "processor" : "card";
  }
  /** frameMs: from picture to picture. gpuMs: time of the graphics card, or 0 where nobody knows it. scale: resolution in use. */
  add(frameMs, gpuMs, scale, lowest) {
    if (!this.budget || !(frameMs > 0) || frameMs > 250) return; // a pause or another tab, not a slow frame
    this.ms += frameMs; this.frames++; this.allMs += frameMs; this.allFrames++;
    if (frameMs > this.budget * 1.3) this.late++;
    if (gpuMs > 0) { this.gpuMs += gpuMs; this.gpuFrames++; this.allGpu += gpuMs; this.allGpuFrames++; }
    if (this.ms < WINDOW_MS || this.frames < LEAST_FRAMES) return;
    const slow = this.late > this.frames * 0.3, gpu = this.gpuFrames > 8 ? this.gpuMs / this.gpuFrames : 0;
    this._begin();
    this.windows++;
    if (!slow) return;
    this.lateWindows++;
    if (gpu > 0 && gpu < this.budget * 0.8) this.processor++;
    else if (scale <= lowest + 0.01) this.card++; // before that the resolution has its turn
  }
}

/** Which picture to draw. Knows no page: `store` keeps text, `place` names graphics card and window. */
export class AutoLevel {
  constructor(store, place = "", first = "high") { this.store = store; this.first = first; this.move(place); }
  move(place) {
    this.place = place;
    const all = this.read(), own = all.find((e) => e.place === place);
    this.level = LEVELS.includes(own?.level) ? own.level : this.first;
    this.scale = own?.scale >= 0.5 && own.scale <= 1 ? own.scale : 1;
    this.before = 0; // time of a frame before the last step down
    this.firm = own?.firm === true; // going lower has been tried and did not help
    this.fine = FINE.includes(own?.fine) ? own.fine : 1;
    this.fineFirm = own?.fineFirm === true; // finer was too much once
  }
  read() { try { const all = JSON.parse(this.store.get(KEY)); return Array.isArray(all) ? all.filter((e) => e && typeof e.place === "string") : []; } catch { return []; } }
  keep() {
    const entry = { place: this.place, level: this.level, scale: this.scale, firm: this.firm, ...(this.fine > 1 || this.fineFirm ? { fine: this.fine, fineFirm: this.fineFirm } : {}) };
    this.store.set(KEY, JSON.stringify([entry, ...this.read().filter((e) => e.place !== this.place)].slice(0, KEPT)));
  }
  learnScale(scale) { if (scale !== this.scale) { this.scale = scale; this.keep(); } }
  /** After a drive, before next(): how fine the next picture is drawn. Up while the card has little to do, back at the first sign of trouble. */
  finer(judge) {
    const at = FINE.indexOf(this.fine);
    if (!judge.windows) return this.fine;
    if (at > 0 && (judge.lateWindows || this.scale < 1)) { this.fine = FINE[at - 1]; this.fineFirm = true; this.scale = 1; this.keep(); }
    else if (this.level === "high" && !this.fineFirm && !judge.lateWindows && this.scale === 1 && at < FINE.length - 1 && judge.cardShare > 0 && judge.cardShare < IDLE[at]) { this.fine = FINE[at + 1]; this.keep(); }
    return this.fine;
  }
  /** After a drive: the level for the next one. A step that gained nothing is taken back, so nobody looks at a poor picture for no reason. */
  next(judge) {
    const at = LEVELS.indexOf(this.level), mean = judge.mean;
    if (this.before && mean) {
      const gained = mean < this.before * 0.93;
      this.before = 0;
      if (!gained && at > 0) { this.level = LEVELS[at - 1]; this.firm = true; this.keep(); judge.clear(); return this.level; }
    }
    if (judge.cause && !this.firm && at < LEVELS.length - 1) {
      this.before = mean;
      this.level = LEVELS[at + 1];
      this.keep();
    }
    judge.clear();
    return this.level;
  }
}
