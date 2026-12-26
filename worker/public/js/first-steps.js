// The first laps of a new driver: the keys before the start, a few hints when they matter, three goals.
// Whoever has a best lap already sees none of this.
import { Bindings } from "./bindings.js";

const $ = (id) => document.getElementById(id);
const KEY = "sttr-first-steps";
const read = () => { try { return localStorage.getItem(KEY); } catch { return "done"; } };
const write = (v) => { try { localStorage.setItem(KEY, v); } catch { /* It counts for this visit. */ } };

export const coarse = () => typeof matchMedia === "function" && matchMedia("(pointer:coarse)").matches;

let used = null; // the device last touched
const WHEEL = /wheel|fanatec|moza|simucube|simagic|thrustmaster t\d|logitech g(29|27|25|920|923)|cammus|asetek/i;
/** keyboard, pad, wheel or touch: what the hands are on, as far as the page can know. */
export function device() {
  const pads = typeof navigator !== "undefined" && navigator.getGamepads ? [...navigator.getGamepads()].filter(Boolean) : [];
  if (used === "pad" || (!used && pads.length)) {
    if (pads.some((p) => WHEEL.test(p.id))) return "wheel";
    if (pads.length) return "pad";
  }
  if (used === "touch" || (!used && coarse())) return "touch";
  return "keyboard";
}
let table = null;
/** The names of the player's own keys. The game hands over its table; before that the saved one is read. */
export const useNames = (bindings) => { table = bindings; };
export const names = () => (table ??= new Bindings({ get: (key) => { try { return localStorage.getItem(key); } catch { return null; } }, set() {} }));
const caps = (id, pad) => [0, 1].map((slot) => names().label(id, { device: pad ? "pad" : "keyboard", slot })).filter(Boolean);
const padSteer = () => names().pad.steerLeft[0] === "lx-" && names().pad.steerRight[0] === "lx+"
  ? ["Left stick"] : [caps("steerLeft", true)[0], caps("steerRight", true)[0]];
function touchGuide() {
  // The loading screen precedes the controls. Once mounted, trust the live
  // mode, including the fallback when the phone declines motion access.
  const modes = $("touchPad")?.classList;
  let steer = ["buttons", "tilt", "thumb"].find((mode) => modes?.contains(mode));
  let auto = modes?.contains("auto");
  if (!steer) {
    try {
      const saved = JSON.parse(localStorage.getItem("sttr-touch"));
      steer = saved?.steer;
      auto = saved?.autoGas === true;
    } catch { /* first visit */ }
  }
  return {
    steer: steer === "buttons" ? "Tap arrows to steer" : steer === "tilt" ? "Tilt to steer" : "Slide to steer",
    pedals: auto ? "Auto gas · hold Brake to slow" : "Gas and Brake on the right",
  };
}
const keysFor = {
  keyboard: () => [[caps("gas"), "Accelerate"], [caps("brake"), "Brake"], [[caps("steerLeft")[0], caps("steerRight")[0]], "Steer"], [caps("reset"), "Restart"]],
  pad: () => [[caps("gas", true), "Accelerate"], [caps("brake", true), "Brake"], [padSteer(), "Steer"], [["Menu"], "Pause"]],
  touch: () => { const t = touchGuide(); return [[[], t.steer], [[], t.pedals]]; },
  wheel: () => [[[], "Pedals and wheel are ready"], [["I"], "Setup, if one does not answer"]],
};
export const goWords = (kind = device()) => (kind === "touch" ? "Hold Gas to accelerate" : kind === "wheel" ? "Press the throttle to accelerate"
  : `Hold ${caps("gas", kind === "pad").join(" or ")} to accelerate`);

/** The keys of a device as nodes for a .keyLine box. */
export function keyLine(kind = device()) {
  return keysFor[kind]().map(([keys, what]) => {
    const item = document.createElement("span");
    for (const key of keys.filter(Boolean)) { const k = document.createElement("kbd"); k.textContent = key; item.append(k); }
    item.append(what);
    return item;
  });
}

/** What the page itself shows, for a game that hands over nothing. */
function fromPage() {
  const cd = $("countdown");
  return { driving: document.body.classList.contains("racing") && !document.body.classList.contains("reviewing") && !document.querySelector("dialog[open]"),
    waiting: Boolean(cd && cd.style.display !== "none" && !/^(GO|LIGHTS)/.test(cd.textContent)),
    speed: Number($("speed")?.textContent) / 3.6 || 0, throttle: 0 };
}

export const HINTS = Object.freeze({
  brake: "Yellow marks on the road: lift. Red marks: brake.",
  nobrake: "Brake before the turn, not in it.",
  grass: "Grass has little grip. Ease off and steer gently.",
  spin: "Spun? Restart and try again at once.",
  sector: "Stay on the track at every sector line, or the lap does not count.",
  ghost: "The see-through car is your target.",
  finish: "Last turns. Cross the line for your first time.",
});
/**
 * Which hint fits the moment, given what was said already. Pure: the clock and the page are the caller's.
 * s: { speed m/s, progress 0..1, offTrack, spin, toTurnM, sector, ghostNear, line, restart }
 */
export function hintFor(s, said, max = 6) {
  if (said.size >= max) return null;
  const once = (id) => (said.has(id) ? null : id);
  if (s.spin && once("spin")) return "spin";
  if (s.offTrack && once("grass")) return "grass";
  const brake = s.line ? "brake" : "nobrake";
  if (s.speed > 14 && s.toTurnM !== null && s.toTurnM < 260 && !said.has("brake") && !said.has("nobrake")) return brake;
  if (s.ghostNear && s.speed > 14 && (said.has("brake") || said.has("nobrake")) && once("ghost")) return "ghost";
  if (s.race || !(s.sector >= 1)) return null; // the grid of a race stands behind the line, at the end of a lap
  if (once("sector")) return "sector";
  if (s.progress > 0.86 && once("finish")) return "finish";
  return null;
}

const GOALS = [["lap", "finish a clean lap"], ["medal", "beat the bronze time"], ["turn", "improve one turn in Practice"]];
const OFFER_AT = 5;

export const firstSteps = {
  game: null, said: new Set(), done: new Set(), timer: 0, stillMs: 0, keysUntil: 0, hintUntil: 0, quietUntil: 0,
  /** A new driver: nothing remembered and no best lap on this device. */
  rookie() {
    const saved = read();
    if (saved === "done") return false;
    if (saved) return true;
    try { for (let i = 0; i < localStorage.length; i++) if (/^sttr-best-/.test(localStorage.key(i))) return false; } catch { return false; }
    return true;
  },
  get active() { return this.on === true; },
  save() { write(this.done.size >= GOALS.length ? "done" : JSON.stringify({ h: [...this.said], g: [...this.done] })); },
  load() {
    this.said.clear(); this.done.clear();
    try { const s = JSON.parse(read()); s?.h?.forEach((x) => HINTS[x] && this.said.add(x)); s?.g?.forEach((x) => this.done.add(x)); } catch { /* A fresh start. */ }
  },
  /** Before the start screen is shown. */
  prepare() {
    this.on = this.rookie();
    const seen = (kind) => { if (used !== kind) { used = kind; this.showKeys(); } };
    addEventListener("keydown", (e) => { if (e.isTrusted) seen("keyboard"); }, true);
    addEventListener("touchstart", () => seen("touch"), { capture: true, passive: true });
    addEventListener("gamepadconnected", () => seen("pad"));
    addEventListener("gamepaddisconnected", () => { used = null; this.showKeys(); });
    const pad = $("touchPad");
    if (pad) new MutationObserver(() => {
      if (this.on && device() === "touch") this.showKeys();
    }).observe(pad, { attributes: true, attributeFilter: ["class"] });
    $("hintSkip").onclick = () => this.skip();
    if (!this.on) return;
    this.load();
    this.showKeys();
    this.watch();
  },
  /** Called once by the game with { state, best, bronze }. Without it the page is read instead. */
  start(game) { this.game = game; },
  again() { write(JSON.stringify({ h: [], g: [...this.done] })); this.on = true; this.load(); this.showKeys(); this.watch(); },
  skip() { this.on = false; write("done"); this.hide(); $("howTo").hidden = true; $("howDrive").hidden = true; },
  hide() { $("hint").hidden = true; this.hintUntil = 0; },
  showKeys() {
    const box = $("howTo");
    if (!box) return;
    box.hidden = !this.on;
    if (this.on) { box.className = "keyLine"; box.replaceChildren(...keyLine()); }
    if (!$("howDrive").hidden && !this.big) $("howDrive").replaceChildren(this.lineBox());
  },
  lineBox(kind = device()) {
    const d = document.createElement("div");
    d.className = "keyLine";
    // The pedals already have labels. Place one cue beside the steering control.
    if (kind === "touch") d.textContent = touchGuide().steer;
    else d.append(...keyLine(kind));
    return d;
  },
  watch() { if (!this.timer) this.timer = setInterval(() => this.tick(200), 200); },
  /** Five times a second while a new driver drives. */
  tick(ms) {
    if (!this.on) { clearInterval(this.timer); this.timer = 0; return; }
    const s = this.game?.state?.() ?? fromPage(), now = performance.now(), how = $("howDrive");
    if (!s.driving) {
      if (!how.hidden) how.hidden = true;
      this.stillMs = 0; this.wasWaiting = false;
      if (this.hintUntil && !s.paused) this.hide();
      return;
    }
    const kind = device();
    if (s.waiting) { this.wasWaiting = true; this.keysUntil = now + 10_000; }
    const canStart = !s.waiting && !s.inPit && !s.over && !(kind === "touch" && $("touchPad")?.classList.contains("auto"));
    this.stillMs = canStart && s.speed < 1 && !(s.throttle > 0.1) ? this.stillMs + ms : 0;
    if (!canStart) this.big = false;
    else if (this.stillMs >= 3000) this.big = true;
    if (s.speed >= 5) { this.big = false; this.keysUntil = 0; }
    const want = this.big ? "big" : !this.said.size && !this.done.has("lap") && now < this.keysUntil ? "keys" : "";
    // Leave the last layout intact until its fade has finished.
    if (want && (how.hidden || how.dataset.shows !== want + kind)) {
      how.dataset.shows = want + kind;
      how.classList.toggle("big", want === "big");
      if (want === "big") { const p = document.createElement("div"); p.className = "keyLine"; p.textContent = goWords(kind); how.replaceChildren(p); }
      else how.replaceChildren(this.lineBox(kind));
    }
    how.hidden = !want;
    if (this.hintUntil && now > this.hintUntil) { this.hide(); this.quietUntil = now + 2500; }
    if (this.hintUntil || now < this.quietUntil || s.waiting || s.busy || this.big || !this.game?.state) return;
    const id = hintFor(s, this.said);
    if (!id) return;
    this.said.add(id);
    this.save();
    $("hintText").textContent = id === "spin" && device() === "keyboard" ? `Spun? Press ${caps("reset")[0] ?? "Esc"} to start again at once.` : HINTS[id];
    $("hint").hidden = false;
    this.hintUntil = now + 5000;
  },
  goalLine() {
    const next = GOALS.find(([id]) => !this.done.has(id));
    if (!next) return "All three goals done. You know the way now.";
    const bronze = next[0] === "medal" ? this.game?.bronze?.() : null;
    return `Goal ${this.done.size + 1} of 3: ${next[1]}${bronze ? ` (${clockOf(bronze)})` : ""}.`;
  },
  /** After a clean lap: the lines for the result page. */
  lapDone({ medal = null, laps = 0 } = {}) {
    const out = [];
    if (this.on) {
      const before = this.done.size;
      this.done.add("lap");
      if (medal) this.done.add("medal");
      this.save();
      out.push((this.done.size > before ? "Goal reached. " : "") + this.goalLine());
      if (this.done.size >= GOALS.length) { this.on = false; $("howTo").hidden = true; }
    }
    if (laps >= OFFER_AT && $("lineMode")?.value === "zones") {
      let offered = "1";
      try { offered = localStorage.getItem("sttr-line-offer"); localStorage.setItem("sttr-line-offer", "1"); } catch { /* Ask next time. */ }
      if (!offered) out.unshift({ text: "You know the braking marks now. Drive without them?", button: "Switch them off", action: () => {
        const line = $("lineMode"); line.value = "off"; line.dispatchEvent(new Event("input", { bubbles: true }));
      } });
    }
    return out;
  },
  turnDone() {
    if (!this.on || this.done.has("turn")) return [];
    this.done.add("turn");
    this.save();
    if (this.done.size >= GOALS.length) { this.on = false; $("howTo").hidden = true; }
    return ["Goal reached. " + this.goalLine()];
  },
};
const clockOf = (ms) => `${Math.floor(ms / 60000)}:${(Math.floor(ms / 100) / 10 % 60).toFixed(1).padStart(4, "0")}`;
