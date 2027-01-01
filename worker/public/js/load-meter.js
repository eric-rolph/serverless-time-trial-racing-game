/**
 * load-meter.js — the bar on the loading screen moves with time.
 *
 * At every moment the rest of the bar stands for the rest of the wait. What is left is estimated
 * from this browser's own last visit, or from typical times on the first one, and corrected by how
 * fast the finished steps really were and by real counts (bytes, shaders) inside the long ones.
 * The movement is an animation of the compositor, so it goes on while a step keeps the page busy.
 */

import { LOW_PICTURES } from "./loader.js";

// [step, ms on a first visit, ms on a later one]. The first visit builds every shader.
export const STEPS = [
  ["code", 700, 300], ["data", 250, 130], ["track", 500, 520], ["assets", 60, 20], ["car", 600, 500], ["land", 2900, 2500],
  ["light", 370, 80], ["shaders", 10000, 3500], ["grid", 1000, 700],
];
const DOWNLOADS = new Set(["code", "data", "assets"]);
const named = (folder, type, names) => names.split(" ").map((n) => `${folder}/${n}.${type}`);
/** Everything the step "assets" waits for. load-meter.test.js compares it with what the modules ask for. */
export const FILES = [
  ...named("models", "glb", "ar01_body f1_helmet"),
  ...named("textures", "webp", "tree_leaf tree_leaf_n tree_bark tree_far_dry_s tree_far_dry_n_s ground_strip ground_props"),
  ...named("textures", "webp", "rail rail_n zinc edge marks kerb kerb_n tram concrete concrete_n wall wall_n suit_folds"),
];
/** One of these landscapes besides, or one of its size from the same country. The dry one does without the green woods. */
export const landFiles = (site) => [`textures/land/${site}_land.bin`, `textures/land/${site}_color.webp`, `textures/land/${site}_shape.webp`,
  ...(site === "moab" ? named("textures/land", "webp", "moab_wall rocks_color rocks_relief rocks_face rocks_scree").concat("textures/land/rocks_land.bin", "textures/land/sand.webp")
    : named("textures", "webp", "tree_far_wood_s tree_far_wood_n_s ground_turf land/trees land/canopy")), ...(site === "alpine" ? ["textures/land/alpine_wall.webp"] : [])];
// Size of the plain files. build.mjs packs them and writes the sizes it got into the page.
const sizes = globalThis.apexBytes ?? { code: 12_600_000, assets: 7_400_000 };
export const BYTES = LOW_PICTURES && sizes.mobileAssets ? { ...sizes, assets: sizes.mobileAssets } : sizes;
const NO_NEWS = 20_000; // so long without a file while the code arrives, and the page says that it is waiting
const KEY = "sttr-load-times";
// One visit on a busy computer should not set the pace for the next
const mean = (now, last) => Object.fromEntries(Object.entries(now).map(([k, v]) => [k, last?.[k] > 0 ? Math.round((v + last[k]) / 2) : v]));
const isCode = (url) => /\.js(\?|$)/.test(url);
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/** How long the remaining steps take. Pure numbers, no page. */
export class LoadEstimate {
  constructor({ again = false, last = null } = {}) {
    this.expected = Object.fromEntries(STEPS.map(([id, first, later]) => [id, last?.[id] > 0 ? last[id] : again ? later : first]));
    this.took = {};
    this.step = -1;
    this.since = 0;
    this.share = 0;
  }
  start(id, now) {
    const at = STEPS.findIndex((s) => s[0] === id);
    if (at <= this.step) return;
    if (this.step >= 0) this.took[STEPS[this.step][0]] = now - this.since;
    this.step = at; this.since = now; this.share = 0;
  }
  progress(share) { this.share = clamp(share, this.share, 1); }
  /** This visit against the expectation, from the steps that are done. Downloads say nothing about the computer. */
  pace() {
    let real = 400, planned = 400;
    for (const id in this.took) if (!DOWNLOADS.has(id)) { real += this.took[id]; planned += this.expected[id]; }
    return clamp(real / planned, 0.35, 5);
  }
  /** [ms left in this step, ms left in all] */
  left(now) {
    const pace = this.pace(), cost = (i) => this.expected[STEPS[i][0]] * (DOWNLOADS.has(STEPS[i][0]) ? 1 : pace);
    let step = 0, later = 0;
    if (this.step >= 0) {
      const gone = now - this.since, plan = cost(this.step);
      // A count of what is done beats any plan, the more so the further it is
      const guess = this.share > 0.025 ? gone * (1 - this.share) / this.share : Math.max(plan - gone, plan * 0.12);
      const trust = Math.cbrt(this.share);
      step = this.share > 0.025 ? guess * trust + Math.max(plan - gone, guess * 0.5) * (1 - trust) : guess;
    }
    for (let i = this.step + 1; i < STEPS.length; i++) later += cost(i);
    return [step, step + later];
  }
}

/** Where the bar is and where it goes from here. */
export class LoadCurve {
  constructor() { this.from = 0; this.at = 0; this.aim = 0; this.ms = 1; this.slow = 0; this.slowMs = 1; }
  value(now) {
    const t = now - this.at;
    return t < this.ms ? this.from + (this.aim - this.from) * Math.max(0, t / this.ms)
      : this.aim + (this.slow - this.aim) * Math.min(1, (t - this.ms) / this.slowMs);
  }
  /** The rest of the bar shared out over the rest of the time. A step that takes longer than planned slows the bar, it does not stop it. */
  plan(now, step, all) {
    this.from = this.value(now); this.at = now;
    this.ms = Math.max(40, step);
    this.aim = Math.min(0.985, this.from + (1 - this.from) * clamp(step / Math.max(all, 1), 0, 1));
    this.slow = this.aim + (Math.max(this.aim, 0.985) - this.aim) * 0.3;
    this.slowMs = this.ms * 3 + 1500;
  }
}

class LoadMeter {
  constructor() {
    this.bar = document.querySelector("#loadBar i");
    this.curve = new LoadCurve();
    this.over = !this.bar;
    this.hidden = document.hidden;
    try { this.saved = JSON.parse(localStorage.getItem(KEY)) ?? {}; } catch { this.saved = {}; }
    // Which visit this is shows only once the code has arrived; the last one is the best guess until then
    this.estimate = new LoadEstimate({ again: !!this.saved.version, last: this.saved.version ? this.saved.again ?? this.saved.first : null });
    if (this.over) return;
    this.halted = false;
    addEventListener("error", (this.onError = (e) => this._failed(e)), true);
    this.estimate.since = 0; this.estimate.step = 0; // the browser has been loading code since the page was opened
    this.seen = { code: 0, assets: 0, wire: 0 };
    this.watcher = new PerformanceObserver((list) => this._arrived(list.getEntries()));
    this.watcher.observe({ type: "resource", buffered: true });
    this._wait();
    this._move();
  }
  /** Nothing tells a page that a script hangs. */
  _wait() {
    clearTimeout(this.waiting);
    if (!this.halted && STEPS[this.estimate.step]?.[0] === "code") this.waiting = setTimeout(() => {
      this._say("Your connection is slow. Still waiting for the game.", "info");
      this._offer();
    }, NO_NEWS);
  }
  _say(words, cls) {
    const text = document.querySelector("#statusText");
    text.textContent = words;
    text.className = cls;
    document.querySelector("#status").hidden = false;
  }
  /** The button under the bar. Without `then` it loads the page again; what has arrived is not fetched twice. */
  _offer(words = "Try again", then = null) {
    const button = document.querySelector("#tryAgain");
    if (!button) return;
    button.textContent = words;
    button.onclick = () => { button.hidden = true; then ? then() : location.reload(); };
    button.hidden = false;
  }
  /** Says what is missing and resolves when the player wants another try. */
  async ask(text, words) {
    this._say(text, "bad");
    this.stop();
    if (!this.over) await new Promise((resolve) => this._offer(words, resolve));
    this._goOn();
  }
  _goOn() {
    this.halted = false;
    this.bar?.parentElement.classList.remove("stopped");
    const button = document.querySelector("#tryAgain");
    if (button) button.hidden = true;
    this._move();
  }
  _arrived(entries) {
    for (const e of entries) {
      const kind = isCode(e.name) ? "code" : /\/(models|textures)\//.test(e.name) ? "assets" : null;
      if (kind) this.seen[kind] += e.decodedBodySize;
      this.seen.wire += e.transferSize > 0 ? e.encodedBodySize : 0;
    }
    this._wait();
    const id = STEPS[this.estimate.step]?.[0];
    if (id === "code" || id === "assets") this.progress(this.seen[id] / BYTES[id]);
  }
  /** A script that did not arrive, or an error that ended one. Without this the page would look busy for ever. */
  _failed(e) {
    if (this.halted) return; // the game has said what is wrong
    const missing = e.target?.tagName === "SCRIPT";
    if (!missing && !(e instanceof ErrorEvent && e.filename.startsWith(location.origin) && !e.message.startsWith("ResizeObserver"))) return;
    this._say(missing ? "Part of the game did not arrive. Reload to try again." : `The game could not start: ${e.error?.message ?? e.message}. Reload to try again.`, "bad");
    this.stop();
  }
  _move() {
    if (this.over || this.halted) return;
    const now = performance.now(), c = this.curve;
    c.plan(now, ...this.estimate.left(now));
    const was = this.run, all = c.ms + c.slowMs, at = (x) => `scaleX(${x.toFixed(4)})`;
    this.run = this.bar.animate([{ transform: at(c.from) }, { transform: at(c.aim), offset: c.ms / all }, { transform: at(c.slow) }], { duration: all, fill: "both" });
    was?.cancel();
  }
  /** Begin a step. Resolves when the page has drawn it, so that the work that follows may block. */
  start(id) {
    if (this.over) return Promise.resolve();
    if (this.halted) this._goOn(); // what went wrong did not stop the game
    const now = performance.now(), e = this.estimate;
    if (id === "data") {
      // The size of the code tells versions apart: a new one builds its shaders again
      this.version = performance.getEntriesByType("resource").reduce((n, r) => n + (isCode(r.name) ? r.decodedBodySize : 0), 0);
      const { version, first, again } = this.saved, same = version === this.version;
      this.again = same;
      const fresh = new LoadEstimate({ again: same, last: same ? again : first });
      e.expected = fresh.expected;
      const rate = this.seen.wire / Math.max(now, 1); // bytes per ms so far
      if (!same && rate > 0 && this.seen.wire > 200_000) e.expected.assets = Math.max(20, BYTES.assets / rate - e.expected.track);
    }
    e.start(id, now);
    clearTimeout(this.waiting);
    performance.mark(`load:${id}`);
    if (id === "assets") this.progress(this.seen.assets / BYTES.assets); else this._move();
    this.hidden ||= document.hidden;
    return drawn();
  }
  progress(share) { this.estimate.progress(share); this._move(); }
  /** Fill the bar, remember how long everything took and let go. */
  async done() {
    if (this.over) return;
    const now = performance.now();
    this.estimate.took[STEPS[this.estimate.step][0]] = now - this.estimate.since;
    performance.mark("load:done");
    this._letGo();
    if (!this.hidden && !document.hidden) { // a tab in the background is slowed down and would spoil the next estimate
      const took = Object.fromEntries(Object.entries(this.estimate.took).map(([k, v]) => [k, Math.round(v)]));
      const { version, first } = this.saved, keep = { version: this.version, first: this.again ? first : took, again: this.again ? mean(took, this.saved.again) : undefined };
      if (this.again || version !== this.version) try { localStorage.setItem(KEY, JSON.stringify(keep)); } catch { /* the next visit uses typical times */ }
    }
    const from = this.curve.value(now), was = this.run;
    this.over = true;
    this.run = this.bar.animate([{ transform: `scaleX(${from.toFixed(4)})` }, { transform: "scaleX(1)" }], { duration: 110, fill: "both" });
    was?.cancel();
    await Promise.race([this.run.finished, new Promise((r) => setTimeout(r, 200))]).catch(() => {});
  }
  /** The bar once more, for what is still to do when the player wants to drive: shares from 0 to 1, each reached in about `ms`. */
  cover(share, ms = 250) {
    if (!this.bar) return;
    const from = share > 0 && this.covered || 0, was = this.run;
    this.covered = Math.max(from, share);
    this.run = this.bar.animate([{ transform: `scaleX(${from.toFixed(4)})` }, { transform: `scaleX(${this.covered.toFixed(4)})` }], { duration: ms, fill: "both" });
    was?.cancel();
  }
  /** Loading has failed: the bar stays where it is, unless another step begins after all. */
  stop() {
    if (this.over || this.halted) return;
    clearTimeout(this.waiting);
    const now = performance.now(), c = this.curve;
    c.from = c.aim = c.slow = c.value(now); c.at = now;
    this.halted = true;
    this.run?.cancel();
    this.bar.style.transform = `scaleX(${c.from.toFixed(4)})`;
    this.bar.parentElement.classList.add("stopped");
    this._offer();
  }
  _letGo() {
    clearTimeout(this.waiting);
    this.watcher.disconnect();
    removeEventListener("error", this.onError, true);
  }
}

/** The next frame is on the screen (a hidden tab draws none, so do not wait for it for long). */
const drawn = () => new Promise((resolve) => {
  const wait = setTimeout(resolve, 90);
  requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(wait); resolve(); }));
});

export const loadMeter = typeof document === "undefined" ? null : new LoadMeter();
