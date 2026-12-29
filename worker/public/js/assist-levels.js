// Three steps of driving help for every device. All of it shapes the inputs before
// they are rounded and recorded, so a replay needs to know nothing about it.

export const DEFAULT_LEVEL = "normal";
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

  get offered() { return this._offered || this.store.get(OFFER_KEY) === "1"; }
  set offered(on) { this._offered = on; this.store.set(OFFER_KEY, on ? "1" : "0"); }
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
    this.pedals = doc.getElementById("proPedals");
    if (this.pedals) {
      this.pedals.onchange = () => {
        input.setKbAssist({ proPedals: this.pedals.checked });
        this.show();
      };
      for (const id of ["fineGas", "fineBrake"]) {
        const slider = doc.getElementById(id);
        slider.oninput = () => {
          input.setKbAssist({ [id]: Number(slider.value) / 100 });
          doc.getElementById(id + "Val").value = slider.value + "%";
        };
      }
    }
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
    this.syncSwitches();
  }

  syncSwitches() {
    const { input, doc } = this;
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
    const keyboard = input.device === "keyboard";
    this.note.textContent = `For ${DEVICE_NAMES[input.device]}. Every device keeps its own choice.` +
      (keyboard && now !== "pro" ? " Pro lets you set partial pedal levels." : "");
    if (!this.pedals) return;
    const show = keyboard && input.canUseProPedals;
    this.pedals.checked = input.kbAssist.proPedals;
    this.doc.getElementById("proPedalRow").hidden = !show;
    this.doc.getElementById("proPedalGuide").hidden = !show || !this.pedals.checked;
    for (const id of ["fineGas", "fineBrake"]) {
      const slider = this.doc.getElementById(id);
      this.doc.getElementById(id + "Row").hidden = !show || !this.pedals.checked;
      slider.value = Math.round(input.kbAssist[id] * 100);
      this.doc.getElementById(id + "Val").value = slider.value + "%";
    }
  }
}

/** A one-time, non-blocking suggestion. Only an explicit choice changes the car. */
export function offerHelp(input, { root = document.getElementById("race"), ms = 15000 } = {}) {
  const doc = root?.ownerDocument, template = doc?.getElementById("easySuggestion");
  if (!template || root.querySelector("#helpOffer") || doc.querySelector("dialog[open]")) return null;
  const win = doc.defaultView, box = template.content.firstElementChild.cloneNode(true);
  const yes = box.querySelector(".takeEasy"), no = box.querySelector(".keepNormal");
  const device = input.device, pad = device === "pad", touch = device === "touch";
  const up = pad && !input.bindings.padUsed.has("dpadUp");
  const left = pad && !input.bindings.padUsed.has("dpadLeft");
  const back = !input.bindings.actionFor({ code: "Backspace" });
  const hint = (button, symbol, label) => {
    if (!label || touch) return;
    const key = doc.createElement("kbd");
    key.textContent = symbol;
    key.title = label;
    key.setAttribute("aria-hidden", "true");
    if (!pad) button.setAttribute("aria-keyshortcuts", label);
    button.append(key);
  };
  hint(yes, pad ? "↑" : "↵", pad ? up && "D-pad up" : "Enter");
  hint(no, pad ? "←" : "⌫", pad ? left && "D-pad left" : back && "Backspace");

  let timer, poll, closed = false;
  const active = () => input.device === device && !doc.querySelector("dialog[open]")
    && (!input.canOfferHelp || input.canOfferHelp());
  function close(take = false) {
    if (closed) return;
    closed = true;
    win.clearTimeout(timer);
    win.clearInterval(poll);
    win.removeEventListener("keydown", key, true);
    box.remove();
    input.answerHelp = null;
    input.dismissHelp = null;
    if (take && active()) input.levelButtons.choose("easy");
  }
  function key(e) {
    if (!active() || e.repeat || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.code !== "Enter" && !(back && e.code === "Backspace")) return;
    if (e.target.closest?.("input,textarea,select,button,[contenteditable]")) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    close(e.code === "Enter");
  }
  yes.onclick = () => close(true);
  no.onclick = () => close();
  input.dismissHelp = () => close();
  if (pad) input.answerHelp = (upEdge, leftEdge) => {
    if (left && leftEdge) close();
    else if (up && upEdge) close(true);
    else return false;
    return true;
  };
  root.append(box);
  win.addEventListener("keydown", key, true);
  timer = win.setTimeout(input.dismissHelp, ms);
  poll = win.setInterval(() => { if (!active()) close(); }, 200);
  return box;
}
