// Three steps of driving help for every device. All of it shapes the inputs before
// they are rounded and recorded, so a replay needs to know nothing about it.

export const LEVELS = Object.freeze(["easy", "normal", "pro"]);
export const DEVICES = Object.freeze(["keyboard", "pad", "touch", "wheel"]);

/** What each step switches on. `speedSteer`: full stick is what the front tyres can
 *  use at this speed. `soft`: weaker stability help. `deploy`: wing and battery by
 *  themselves. `brakes`: brakes late before a corner when the driver forgets to.
 *  `gears` and `line`: null leaves the player's own choice alone. */
export const LEVEL_AIDS = Object.freeze({
  easy: Object.freeze({ traction: true, abs: true, stability: true, speedSteer: true, soft: false, deploy: true, brakes: true, gears: "auto", line: "zones" }),
  normal: Object.freeze({ traction: true, abs: true, stability: true, speedSteer: true, soft: true, deploy: false, brakes: false, gears: null, line: null }),
  pro: Object.freeze({ traction: false, abs: false, stability: false, speedSteer: false, soft: false, deploy: false, brakes: false, gears: "manual", line: "off" }),
});

const KEY = "sttr-assist-levels-v1";
const OFFER_KEY = "sttr-assist-offered";
const known = level => LEVELS.includes(level);

/** The step that comes closest to single switches a player set by hand. */
export function nearestLevel(aids) {
  if (!aids || aids.enabled === false || !(aids.traction || aids.abs || aids.stability)) return "pro";
  return aids.traction && aids.abs && aids.stability && aids.brakes && !aids.soft ? "easy" : "normal";
}

/** Which step was chosen for which device. A device without an entry has the
 *  player's own switches. `store` = { get(key), set(key, text) }. */
export class LevelStore {
  constructor(store) {
    this.store = store;
    this.chosen = {};
    try {
      const saved = JSON.parse(store.get(KEY));
      for (const device of DEVICES) if (known(saved?.[device])) this.chosen[device] = saved[device];
    } catch { /* damaged: as if nothing had been chosen */ }
  }

  get(device) { return this.chosen[device] ?? null; }

  set(device, level) {
    if (known(level)) this.chosen[device] = level;
    else delete this.chosen[device];
    this.store.set(KEY, JSON.stringify(this.chosen));
  }

  get offered() { return this.store.get(OFFER_KEY) === "1"; }
  set offered(on) { this.store.set(OFFER_KEY, on ? "1" : "0"); }
}

/** Counts spins and says once when the second one of a lap has happened. */
export class SpinWatch {
  constructor() { this.reset(); }

  reset() {
    this.spins = 0;
    this.sideways = 0;
    this.spinning = false;
    this.progress = 0;
    this.tick = 0;
  }

  /** `slip`: angle of the rear tyres in rad. True on the tick that makes it two. */
  update(slip, speed, progress, tick, dt) {
    if (tick < this.tick || progress < this.progress - 0.5) { this.spins = 0; this.spinning = false; }
    this.tick = tick;
    this.progress = progress;
    const angle = Math.abs(slip);
    if (this.spinning) {
      // One spin ends when the car points where it goes again, or stands.
      this.sideways = angle < 0.2 || speed < 1.5 ? this.sideways + dt : 0;
      if (this.sideways > 0.6) { this.spinning = false; this.sideways = 0; }
      return false;
    }
    this.sideways = angle > 0.75 && speed > 6 ? this.sideways + dt : 0;
    if (this.sideways < 0.08) return false;
    this.spinning = true;
    this.sideways = 0;
    return ++this.spins === 2;
  }
}

const DEVICE_NAMES = Object.freeze({ keyboard: "the keyboard", pad: "the controller", touch: "the touch screen", wheel: "the wheel" });
const LEVEL_NAMES = Object.freeze({ easy: "Easy", normal: "Normal", pro: "Pro" });
// The single switches under the three buttons: element -> what it shows
const SWITCHES = Object.freeze({
  kbAssist: ["keyboard", "enabled"], kbSpeedSteer: ["keyboard", "speedSteer"], kbStability: ["keyboard", "stability"], kbTraction: ["keyboard", "traction"], kbAbs: ["keyboard", "abs"], kbBrakes: ["keyboard", "brakes"],
  padTraction: ["pad", "traction"], padAbs: ["pad", "abs"], padStability: ["pad", "stability"], padBrakes: ["pad", "brakes"],
});

/** The Easy / Normal / Pro buttons (`[data-level]` inside `root`). They always speak
 *  for the device that drives now; every device keeps its own level. */
export class LevelButtons {
  constructor(root, input) {
    this.root = root;
    this.input = input;
    const doc = this.doc = root.ownerDocument;
    this.note = doc.createElement("p");
    this.note.className = "sub";
    root.after(this.note);
    // Capture: one click must not also run an older handler that flips single switches
    root.addEventListener("click", (e) => {
      const level = e.target.closest?.("[data-level]")?.dataset.level;
      if (!level) return;
      e.stopImmediatePropagation();
      this.choose(level);
    }, true);
    root.closest("dialog")?.addEventListener("toggle", () => queueMicrotask(() => this.show()));
    this.show();
  }

  choose(level) {
    const { input, doc } = this;
    input.setLevel(level);
    const line = doc.getElementById("lineMode"), want = LEVEL_AIDS[level].line;
    if (line && want && line.value !== want) {
      line.value = want;
      line.dispatchEvent(new doc.defaultView.Event("input", { bubbles: true }));
    }
    for (const id in SWITCHES) {
      const box = doc.getElementById(id), [device, aid] = SWITCHES[id], aids = input.aidsFor(device);
      if (!box) continue;
      box.checked = Boolean(aids[aid]);
      if (device === "keyboard" && aid !== "enabled") box.disabled = !aids.enabled;
    }
    this.show();
  }

  show() {
    const { input } = this, now = input.level;
    for (const b of this.root.querySelectorAll("[data-level]")) b.setAttribute("aria-pressed", String(b.dataset.level === now));
    this.note.textContent = `For ${DEVICE_NAMES[input.device]}. Every device keeps its own choice.`;
  }
}

const OFFER_STYLE = `#helpOffer{position:absolute;left:50%;top:24%;transform:translateX(-50%);z-index:7;display:flex;align-items:center;gap:12px;max-width:min(92vw,620px);padding:10px 12px 10px 18px;border-radius:8px;background:#0b1321f2;border:1px solid #ffffff3d;color:#fff;font-size:17px;font-weight:600;pointer-events:auto}
#helpOffer button{min-height:44px;padding:4px 16px;border-radius:6px;border:1px solid #ffffff4d;background:#263144;color:#fff;font-size:16px;font-weight:700;white-space:nowrap}#helpOffer button.yes{background:#1c7f5c}#helpOffer kbd{margin-left:8px;font-size:13px}`;

/** Asked once, after the second spin of a lap: more help? Answered with a click, a
 *  tap, Enter or the d-pad, and gone after `ms`. */
export function offerHelp(input, level, { root = document.getElementById("race"), ms = 12000, now = () => performance.now() } = {}) {
  if (!root || root.querySelector("#helpOffer")) return null;
  const doc = root.ownerDocument, win = doc.defaultView, box = doc.createElement("div"), pad = input.device === "pad", touch = input.device === "touch";
  const el = (tag, text, cls = "") => { const e = doc.createElement(tag); e.textContent = text; if (cls) e.className = cls; return e; };
  const yes = el("button", "Yes", "yes"), no = el("button", "No");
  yes.type = no.type = "button";
  if (!touch) { yes.append(el("kbd", pad ? "D-pad ↑" : "Enter")); no.append(el("kbd", pad ? "D-pad ←" : "Backspace")); }
  box.id = "helpOffer";
  box.setAttribute("role", "status");
  box.append(el("style", OFFER_STYLE), el("span", `Two spins this lap. Drive with ${LEVEL_NAMES[level]}?`), yes, no);
  const end = now() + ms;
  let timer = 0;
  const close = (take) => {
    win.clearInterval(timer);
    win.removeEventListener("keydown", key, true);
    box.remove();
    input.asking = false;
    if (take) input.setLevel(level);
  };
  const key = (e) => {
    if (e.code !== "Enter" && e.code !== "Backspace") return;
    if (doc.querySelector("dialog[open]")) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    close(e.code === "Enter");
  };
  win.addEventListener("keydown", key, true);
  timer = win.setInterval(() => {
    const p = pad ? input.readPadRaw?.() : null;
    if (p?.dpadUp) close(true);
    else if (p?.dpadLeft || now() > end) close(false);
  }, 60);
  yes.onclick = () => close(true);
  no.onclick = () => close(false);
  root.append(box);
  input.asking = pad;
  return { box, close };
}
