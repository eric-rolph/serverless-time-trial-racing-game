// "Automatic": first the resolution gives way (frame-budget.js). That helps only while the graphics card is the slow
// part. When the processor is, or when the resolution is at its lowest, this file finds that out from the frames of a
// drive and asks for a simpler picture instead. What it learned is kept for this graphics card and window size.

import { cpuBusy } from "./frame-budget.js";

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

/** Whether the pictures are loaded at half their size: a card with little memory gains by it, a busy processor does not. */
export const halves = (entry, first) => keptLevel(entry, first) === "low" && !entry?.busy;
/** Until January 2027 a level could only sink, so a lower one from that time (it has no `need`) proves nothing: start afresh. */
const keptLevel = (entry, first) => (!LEVELS.includes(entry?.level) || LEVELS.indexOf(entry.level) > LEVELS.indexOf(first) && !entry.need ? first : entry.level);

/** Judges a drive. One frame at a time, no allocation. */
export class Judge {
  constructor(targetFps = 60) { this.setTarget(targetFps); }
  setTarget(fps) { this.budget = fps ? 1000 / fps : 0; this.clear(); }
  clear() {
    this.windows = this.processor = this.card = this.allMs = this.allFrames = this.allGpu = this.allGpuFrames = this.lateWindows = 0;
    this.sinceGpu = 0;
    this.steady = true;
    this._begin();
  }
  _begin() { this.ms = this.frames = this.late = this.busyLate = this.cpuFrames = this.gpuMs = this.gpuFrames = 0; }
  // The mean can hide a bad tail on high-refresh displays. Require at least
  // 95% of frames near the target and a mean within 3%, in every window.
  _onTime() { return this.late <= this.frames * .05 && this.ms <= this.budget * this.frames * 1.03; }
  get canRefine() { return this.windows >= 2 && this.steady && (this.frames < LEAST_FRAMES || this._onTime()); }
  /** Mean time from picture to picture in this drive. */
  get mean() { return this.allFrames ? this.allMs / this.allFrames : 0; }
  /** How much of the time for one picture the card has worked, 0 where nobody knows it. */
  get cardShare() { return this.allGpuFrames > 20 && this.budget ? this.allGpu / this.allGpuFrames / this.budget : 0; }
  /** A drive of some length in which nothing was late and the card, where it tells, had room. */
  get calm() { return this.windows >= 3 && !this.lateWindows && this.cardShare < .6; }
  /** What was too slow for at least half of the drive: "processor", "card" or null. */
  get cause() {
    const slow = this.processor + this.card;
    return !this.windows || slow * 2 < this.windows ? null : this.processor >= this.card ? "processor" : "card";
  }
  /** gpuMs is a newly completed query or zero. busyMs is the work submitted on the previous frame. */
  add(frameMs, gpuMs, scale, lowest, busyMs) {
    if (!this.budget || !(frameMs > 0) || frameMs > 150) return; // a pause or another tab
    this.ms += frameMs; this.frames++; this.allMs += frameMs; this.allFrames++;
    if (Number.isFinite(busyMs)) this.cpuFrames++;
    if (frameMs > this.budget * 1.14) {
      this.late++;
      if (cpuBusy(this.budget, busyMs)) this.busyLate++;
    }
    if (gpuMs > 0 && gpuMs <= 200) {
      this.gpuMs += gpuMs; this.gpuFrames++; this.allGpu += gpuMs; this.allGpuFrames++;
      this.sinceGpu = 0;
    } else if ((this.sinceGpu += frameMs) > 1000) this.steady = false;
    if (this.ms < WINDOW_MS || this.frames < LEAST_FRAMES) return;
    const slow = this.late >= this.frames * .15 || this.ms >= this.budget * this.frames * 1.1;
    const gpu = this.gpuFrames > 8 ? this.gpuMs / this.gpuFrames : 0;
    const spare = gpu > 0 && gpu < this.budget * .8;
    const processor = this.cpuFrames ? this.busyLate >= this.frames * .1 : spare;
    this.steady &&= this._onTime() && gpu > 0;
    this._begin();
    this.windows++;
    if (!slow) return;
    this.lateWindows++;
    // A low CPU cost and a fast GPU suggest a display cap. Without a timer
    // a busy CPU is still evidence, even when resolution stopped at 84%.
    if (processor && (spare || !gpu)) this.processor++;
    else if (!spare && scale <= lowest + 0.01) this.card++; // before that the resolution has its turn
  }
}

/** Which picture to draw. Knows no page: `store` keeps text, `place` names graphics card and window. */
export class AutoLevel {
  constructor(store, place = "", first = "high") { this.store = store; this.first = first; this.move(place); }
  move(place) {
    this.place = place;
    const all = this.read(), own = all.find((e) => e.place === place);
    this.level = keptLevel(own, this.first);
    this.busy = own?.busy === true; // the processor was the reason, not the card
    this.scale = own?.scale >= 0.5 && own.scale <= 1 ? own.scale : 1;
    this.before = 0; // time of a frame before the last step down
    this.firm = own?.firm === true; // going lower has been tried and did not help
    this.fine = this.level === "high" && FINE.includes(own?.fine) ? own.fine : 1;
    this.fineFirm = own?.fineFirm === true; // finer was too much once
    this.good = own?.good > 0 ? own.good : 0; // calm drives in a row on a simpler picture
    this.need = own?.need >= 1 && own.need <= 8 ? own.need : 2; // and how many it takes before the better one is tried again
  }
  read() { try { const all = JSON.parse(this.store.get(KEY)); return Array.isArray(all) ? all.filter((e) => e && typeof e.place === "string") : []; } catch { return []; } }
  keep() {
    const entry = { place: this.place, level: this.level, scale: this.scale, firm: this.firm, ...(this.level !== this.first || this.need > 2 ? { good: this.good, need: this.need, busy: this.busy } : {}), ...(this.fine > 1 || this.fineFirm ? { fine: this.fine, fineFirm: this.fineFirm } : {}) };
    this.store.set(KEY, JSON.stringify([entry, ...this.read().filter((e) => e.place !== this.place)].slice(0, KEPT)));
  }
  learnScale(scale) { if (scale !== this.scale) { this.scale = scale; this.keep(); } }
  clearFine() { if (this.fine !== 1) { this.fine = 1; this.keep(); } }
  /** After a drive, before next(): how fine the next picture is drawn. Up while the card has little to do, back at the first sign of trouble. */
  finer(judge) {
    const at = FINE.indexOf(this.fine);
    if (!judge.windows) return this.fine;
    if (at > 0 && (judge.lateWindows || this.scale < 1)) { this.fine = FINE[at - 1]; this.fineFirm = true; this.scale = 1; this.keep(); }
    else if (this.level === "high" && !this.fineFirm && judge.canRefine && this.scale === 1 && at < FINE.length - 1 && judge.cardShare > 0 && judge.cardShare < IDLE[at]) { this.fine = FINE[at + 1]; this.keep(); }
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
    // A busy hour of the computer must not cost the good picture for ever. After a calm drive the better one gets its chance
    // again; each time that fails, twice as many calm drives are asked for.
    if (at > LEVELS.indexOf(this.first)) {
      if (judge.calm) this.good++; else if (judge.windows) this.good = 0;
      if (this.good >= this.need) {
        this.level = LEVELS[at - 1];
        this.good = 0;
        this.need = Math.min(8, this.need * 2);
        this.firm = false;
        this.keep();
        judge.clear();
        return this.level;
      }
      if (judge.windows) this.keep();
    }
    if (judge.cause && !this.firm && at < LEVELS.length - 1) {
      this.before = mean;
      this.good = 0;
      this.busy = judge.cause === "processor";
      this.level = LEVELS[at + 1];
      this.fine = 1;
      this.keep();
    }
    judge.clear();
    return this.level;
  }
}
