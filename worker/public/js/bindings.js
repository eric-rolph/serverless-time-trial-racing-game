// Which key and which button does what. One table for all devices: driving, menus
// and every hint on the screen read it, so a changed key shows its new name.
//
// Keys are KeyboardEvent.code values. Buttons are names of the normalised controller
// (gamepad-profiles.js): "south", "lb", "rt", or half a stick such as "lx-".
import { BUTTONS, buttonName, detectPadFamily } from "./gamepad-profiles.js";

export const STORAGE_KEY = "sttr-bindings-v1";

const action = (id, name, keys, pad, held = true) =>
  Object.freeze({ id, name, held, keys: Object.freeze(keys), pad: Object.freeze(pad) });

/** `held`: read on every physics tick. The others are single presses for app.js. */
export const ACTIONS = Object.freeze([
  action("steerLeft", "Steer left", ["KeyA", "ArrowLeft"], ["lx-", null]),
  action("steerRight", "Steer right", ["KeyD", "ArrowRight"], ["lx+", null]),
  action("gas", "Accelerate", ["KeyW", "ArrowUp"], ["rt", null]),
  action("brake", "Brake", ["KeyS", "ArrowDown"], ["lt", null]),
  action("shiftUp", "Gear up", ["KeyE", null], ["rb", "east"]),
  action("shiftDown", "Gear down", ["KeyQ", null], ["lb", "west"]),
  action("drs", "Open both wings", ["KeyF", null], ["rs", null]),
  action("boost", "Battery boost", ["KeyX", null], ["south", null]),
  action("handbrake", "Handbrake", ["Space", null], ["ls", null]),
  action("fine", "Fine steering", ["ShiftLeft", "ShiftRight"], [null, null]),
  action("lookBack", "Look back", ["KeyB", "Numpad2"], ["ry+", null]),
  action("camera", "Change camera", ["KeyC", null], ["north", null], false),
  action("limiter", "Pit limiter", ["KeyK", null], ["dpadDown", null], false),
  action("pitRequest", "Request pit stop", ["KeyY", null], ["ry-", null], false),
  action("page", "Next page on the wheel", ["KeyN", null], ["dpadRight", null], false),
  action("reset", "Restart the lap", ["KeyR", null], ["view", null], false),
  action("markPoint", "Save practice point", ["KeyJ", null], [null, null], false),
  action("runPoint", "Return to practice point", ["KeyZ", null], [null, null], false),
  action("gears", "Automatic gears", ["KeyG", null], [null, null], false),
]);
export const ACTION = Object.freeze(Object.fromEntries(ACTIONS.map((a) => [a.id, a])));

// These leave the page or end a capture, so nobody can lose them.
const RESERVED = new Set(["Escape", "Tab", "Enter", "F5", "F11", "F12", "MetaLeft", "MetaRight", "ContextMenu", ""]);
/** What else a key does. Bound to driving, it stops doing that. */
const TAKEN = Object.freeze({
  Digit1: "Chase", Digit2: "Cockpit", Digit3: "Helmet", Digit4: "T-Cam", Digit5: "Bumper",
  Digit6: "Trackside", Digit7: "Rear Wing", Digit8: "Drone",
  KeyI: "Setup", KeyH: "Halo", KeyU: "Display layout", KeyT: "Pedal traces", KeyL: "Light", KeyM: "Sound",
  KeyV: "Mirror", KeyO: "Clear the visor", KeyP: "Pit strategy", BracketLeft: "Look left",
  BracketRight: "Look right", Numpad4: "Look left", Numpad6: "Look right", F1: "Keys and rules", F2: "Cars near me", F3: "Ask the engineer",
});

const NAMES = Object.freeze({
  Space: "Space", ArrowLeft: "←", ArrowRight: "→", ArrowUp: "↑", ArrowDown: "↓", ShiftLeft: "Shift", ShiftRight: "Right Shift",
  ControlLeft: "Ctrl", ControlRight: "Right Ctrl", AltLeft: "Alt", AltRight: "Right Alt", Backspace: "Backspace", CapsLock: "Caps",
  BracketLeft: "[", BracketRight: "]", Semicolon: ";", Quote: "'", Comma: ",", Period: ".", Slash: "/", Backslash: "\\",
  Minus: "-", Equal: "=", Backquote: "`", Insert: "Insert", Delete: "Delete", Home: "Home", End: "End", PageUp: "Page up", PageDown: "Page down",
  NumpadAdd: "Num +", NumpadSubtract: "Num -", NumpadMultiply: "Num *", NumpadDivide: "Num /", NumpadDecimal: "Num .", NumpadEnter: "Num Enter",
});

/** Printed name of a key. `layout`: navigator.keyboard's map, so that a French
 *  keyboard shows Z Q S D; without it the letter of an English keyboard. */
export function keyName(code, layout = null) {
  if (!code) return "";
  if (NAMES[code] && !/^(Bracket|Semi|Quote|Comma|Period|Slash|Back(slash|quote)|Minus|Equal)/.test(code)) return NAMES[code];
  const printed = layout?.get?.(code);
  if (typeof printed === "string" && printed.trim()) return printed.toUpperCase();
  return NAMES[code] ?? code.replace(/^Key|^Digit/, "").replace(/^Numpad/, "Num ");
}

const codeOk = (code) => typeof code === "string" && /^[A-Za-z0-9]{1,24}$/.test(code) && !RESERVED.has(code);
const buttonOk = (name) => typeof name === "string" && Object.hasOwn(BUTTONS, name);

export class Bindings {
  constructor(store = { get: () => null, set() {} }) {
    this.store = store;
    this.layout = null;
    this.family = "xbox";
    this.onChange = null; // another key or button does something now
    this.onNames = null; // the same ones, printed differently
    this.load();
  }

  load() {
    this.keys = {};
    this.pad = {};
    let saved = null;
    try { saved = JSON.parse(this.store.get(STORAGE_KEY)); } catch { /* damaged: defaults */ }
    for (const kind of ["keys", "pad"]) {
      const ok = kind === "keys" ? codeOk : buttonOk, used = new Set(), own = new Set();
      for (const a of ACTIONS) {
        const pair = saved?.[kind]?.[a.id];
        if (!Array.isArray(pair)) continue;
        own.add(a.id);
        this[kind][a.id] = [0, 1].map((i) => {
          if (!ok(pair[i]) || used.has(pair[i])) return null;
          used.add(pair[i]);
          return pair[i];
        });
      }
      // What the player changed wins; a default that collides with it stays empty.
      for (const a of ACTIONS) if (!own.has(a.id)) this[kind][a.id] = a[kind].map((v) => (v && !used.has(v) ? (used.add(v), v) : null));
    }
    this.compile();
  }

  save() {
    const out = { v: 1, keys: {}, pad: {} };
    for (const kind of ["keys", "pad"]) for (const a of ACTIONS) {
      const now = this[kind][a.id];
      if (now[0] !== a[kind][0] || now[1] !== a[kind][1]) out[kind][a.id] = now;
    }
    this.store.set(STORAGE_KEY, JSON.stringify(out));
    this.compile();
    this.onChange?.();
  }

  /** Lookups for the physics loop: nothing is allocated or searched there. */
  compile() {
    this.byCode = new Map();
    this.padRead = {};
    this.padUsed = new Set(ACTIONS.flatMap((a) => this.pad[a.id]));
    for (const a of ACTIONS) {
      this.keys[a.id].forEach((code, slot) => { if (code) this.byCode.set(code, { id: a.id, held: a.held, slot }); });
      this.padRead[a.id] = this.pad[a.id].map((name) => (name ? BUTTONS[name] : null));
    }
  }

  /** What a key press means: an action id, or null. */
  actionFor(event) {
    // Keep Shift+P with the strategy page unless P has been reassigned.
    return this.byCode.get(event?.code)?.id ?? (event?.code === "KeyP" && event.shiftKey ? "pitRequest" : null);
  }
  isHeld(code) { return this.byCode.get(code)?.held === true; }
  /** For the behaviour record: which action, never which key. */
  nameOf(code) {
    const hit = this.byCode.get(code);
    return hit ? (hit.slot ? `${hit.id}.2` : hit.id) : null;
  }

  /** Is one of the two keys of this action among the pressed ones? */
  pressed(set, id) {
    const pair = this.keys[id];
    return (pair[0] !== null && set.has(pair[0])) || (pair[1] !== null && set.has(pair[1]));
  }

  /** 0..1 of a normalised controller. */
  padValue(state, id, ignore = null) {
    const pair = this.padRead[id];
    let most = 0;
    for (let i = 0; i < 2; i++) {
      const b = pair[i];
      if (!b || b === ignore) continue;
      const raw = state[b.field];
      const v = b.sign ? raw * b.sign : raw === true ? 1 : raw || 0;
      if (v > most) most = v;
    }
    return most;
  }
  padPressed(state, id) { return this.padValue(state, id) > 0.55; }
  /** A pedal on a plain button needs the ramp of a digital trigger. */
  padIsDigital(state, id) {
    const pair = this.padRead[id];
    for (let i = 0; i < 2; i++) if (pair[i] && !pair[i].button && state[pair[i].field]) return state.digitalTriggers && !pair[i].sign;
    return pair.some((b) => b?.button) || state.digitalTriggers;
  }

  /** Who has this key or button already: { id, name, slot }, or null. */
  owner(kind, value, except = null) {
    for (const a of ACTIONS) {
      const slot = this[kind][a.id].indexOf(value);
      if (slot >= 0 && !(except && except.id === a.id && except.slot === slot)) return { id: a.id, name: a.name, slot };
    }
    return null;
  }
  /** A fixed function of the page that this key gives up, as text, or null. */
  replaces(code) { return this.byCode.has(code) ? null : (TAKEN[code] ?? null); }
  allowed(kind, value) { return kind === "keys" ? codeOk(value) : buttonOk(value); }

  /** Bind. If the value belongs to another action, the two change places. */
  set(kind, id, slot, value) {
    if (!ACTION[id] || (slot !== 0 && slot !== 1)) return false;
    if (value !== null && !this.allowed(kind, value)) return false;
    const before = this[kind][id][slot];
    if (value === before) return true;
    const other = value === null ? null : this.owner(kind, value, { id, slot });
    if (other) this[kind][other.id][other.slot] = before;
    this[kind][id][slot] = value;
    this.save();
    return true;
  }

  reset() {
    this.store.set(STORAGE_KEY, JSON.stringify({ v: 1, keys: {}, pad: {} }));
    this.load();
    this.onChange?.();
  }
  get changed() {
    return ACTIONS.some((a) => ["keys", "pad"].some((k) => this[k][a.id][0] !== a[k][0] || this[k][a.id][1] !== a[k][1]));
  }

  /** Ask the browser once for the names on this keyboard. */
  async readLayout(nav = globalThis.navigator) {
    try {
      this.layout = await nav?.keyboard?.getLayoutMap?.() ?? null;
      if (this.layout) this.onNames?.();
    } catch { /* the English names stay */ }
  }

  useFamily(padOrFamily) {
    const family = typeof padOrFamily === "string" ? padOrFamily : detectPadFamily(padOrFamily);
    if (family === this.family) return;
    this.family = family;
    this.onNames?.();
  }

  /** Name of the first (or `slot`) key or button of an action, for hints. */
  label(id, { device = "keyboard", slot = null } = {}) {
    const pair = this[device === "pad" ? "pad" : "keys"][id];
    if (!pair) return "";
    const value = slot === null ? pair[0] ?? pair[1] : pair[slot];
    return device === "pad" ? buttonName(value, this.family) : keyName(value, this.layout);
  }

  /** One line with the controller's buttons, for the page of all keys. */
  padLegend() {
    const b = (id) => this.label(id, { device: "pad" });
    const stick = this.pad.steerLeft[0] === "lx-" && this.pad.steerRight[0] === "lx+" ? "Left stick" : `${b("steerLeft")} ${b("steerRight")}`;
    const parts = [[stick, "steer"], [b("gas"), "accelerate"], [b("brake"), "brake"], [`${b("shiftDown")} ${b("shiftUp")}`, "gears"], [b("boost"), "boost"],
      [b("drs"), "active aero"], [b("handbrake"), "handbrake"], [b("camera"), "camera"], [b("limiter"), "pit limiter"], [b("page"), "wheel page"],
      [b("pitRequest"), "request stop"], [b("reset"), "restart"]];
    return parts.filter(([key]) => key.trim()).map(([key, what]) => `${key} ${what}`).join(" · ");
  }

  /** Writes current names into every element with data-action (and data-device="pad"). */
  fillHints(root = globalThis.document) {
    for (const el of root?.querySelectorAll?.("[data-action]") ?? []) {
      const { action: id, device, slot } = el.dataset;
      if (!ACTION[id]) continue;
      const text = this.label(id, { device, slot: slot === undefined ? null : Number(slot) });
      if (el.textContent !== text) el.textContent = text;
      el.hidden = !text;
    }
  }
}

const STYLE = `.keyRow{display:grid;grid-template-columns:minmax(120px,1fr) repeat(4,minmax(58px,88px));gap:6px;align-items:center;padding:5px 0;border-bottom:1px solid #ffffff10;font-size:15px;font-weight:600;color:var(--ink,#f5f8fc)}
.keyRow.top{font-size:13px;font-weight:400;color:#9eb0c6;border:0;padding:8px 0 2px}.keyRow.top b{grid-column:span 2;font-weight:600}
#setupBody .keyRow button{min-height:38px;padding:4px;font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;background:#1c2839;border:1px solid #ffffff26;border-radius:6px;color:inherit}
#setupBody .keyRow button.wait{border-color:var(--accent,#59e1d6);box-shadow:inset 0 0 0 1px var(--accent,#59e1d6)}#setupBody .keyRow button.none{color:#7e8da1}
.keyNote{min-height:44px;display:flex;flex-wrap:wrap;align-items:center;gap:10px;padding:6px 0;font-size:14px;color:#cfd9e6}.keyNote button{min-height:34px}
@media (max-width:620px){.keyRow{grid-template-columns:minmax(84px,1fr) repeat(4,minmax(44px,64px))}#setupBody .keyRow button{padding:4px 0;font-size:13px}}`;

/** The table in Setup > Controls. `readPad()` gives the normalised controller or
 *  null; it is only asked while the player is choosing a button. */
export class BindingsPanel {
  constructor(root, bindings, { readPad = () => null, doc = root.ownerDocument, frame = (fn) => requestAnimationFrame(fn) } = {}) {
    Object.assign(this, { root, bindings, readPad, doc, frame, waiting: null, swap: null });
    this.onKey = (e) => this.key(e);
    this.build();
    doc.defaultView?.addEventListener("keydown", this.onKey, true);
  }

  el(tag, props = {}, ...children) {
    const e = Object.assign(this.doc.createElement(tag), props);
    e.append(...children);
    return e;
  }

  build() {
    this.buttons = [];
    this.note = this.el("div", { className: "keyNote" });
    this.note.setAttribute("role", "status");
    const rows = ACTIONS.map((a) => {
      const row = this.el("div", { className: "keyRow" }, this.el("span", { textContent: a.name }));
      for (const kind of ["keys", "pad"]) for (const slot of [0, 1]) {
        const b = this.el("button", { type: "button", onclick: () => this.wait(kind, a.id, slot) });
        this.buttons.push({ b, a, kind, slot });
        row.append(b);
      }
      return row;
    });
    this.resetButton = this.el("button", { type: "button", textContent: "Reset all keys and buttons", onclick: () => { this.stop(); this.bindings.reset(); this.say("Back to the standard keys."); this.show(); } });
    this.root.replaceChildren(this.el("style", { textContent: STYLE }), this.el("h3", { textContent: "Keys and buttons" }),
      this.el("div", { className: "keyRow top" }, this.el("span", { textContent: "Click a field, then press the new key." }), this.el("b", { textContent: "Keyboard" }), this.el("b", { textContent: "Controller" })),
      ...rows, this.note, this.el("div", { className: "row" }, this.resetButton));
    this.show();
  }

  show() {
    const b = this.bindings;
    for (const { b: button, a, kind, slot } of this.buttons) {
      const on = this.waiting && this.waiting.id === a.id && this.waiting.kind === kind && this.waiting.slot === slot;
      const text = b.label(a.id, { device: kind === "pad" ? "pad" : "keyboard", slot });
      button.textContent = on ? (kind === "pad" ? "Press" : "Press a key") : text || "–";
      button.classList.toggle("wait", !!on);
      button.classList.toggle("none", !text && !on);
      button.setAttribute("aria-label", `${a.name}, ${kind === "pad" ? "controller" : "keyboard"} ${slot + 1}: ${text || "nothing"}`);
    }
    this.resetButton.disabled = !b.changed;
  }

  say(text, ...more) { this.note.replaceChildren(this.doc.createTextNode(text), ...more); }

  wait(kind, id, slot) {
    this.swap = null;
    if (this.waiting?.kind === kind && this.waiting.id === id && this.waiting.slot === slot) return this.stop("");
    this.waiting = { kind, id, slot, down: null };
    this.say(kind === "pad" ? "Press a button or move a stick. Esc leaves it as it is, Delete empties it." : "Press a key. Esc leaves it as it is, Delete empties it.");
    this.show();
    if (kind === "pad") this.poll(this.waiting);
  }

  stop(text) {
    this.waiting = null;
    if (text !== undefined) this.say(text);
    this.show();
  }

  key(e) {
    const w = this.waiting;
    if (!w) return;
    // Nobody else may see this key: it is a choice, not a command.
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.code === "Escape") return this.stop("");
    if (e.code === "Delete" || e.code === "Backspace") { this.bindings.set(w.kind, w.id, w.slot, null); return this.stop(""); }
    if (w.kind === "keys") this.choose(e.code);
  }

  poll(w) {
    if (this.waiting !== w) return;
    if (!this.root.isConnected) return this.stop("");
    const state = this.readPad();
    if (state) {
      const down = new Set(Object.keys(BUTTONS).filter((name) => {
        const b = BUTTONS[name], raw = state[b.field];
        return b.button ? raw === true : (b.sign ? raw * b.sign : raw) > 0.6;
      }));
      // What was already pressed when the field was clicked does not count.
      if (!w.down) w.down = down;
      else {
        const fresh = [...down].find((name) => !w.down.has(name));
        if (fresh) return this.choose(fresh);
        w.down = down;
      }
    }
    this.frame(() => this.poll(w));
  }

  choose(value) {
    const { kind, id, slot } = this.waiting, b = this.bindings;
    if (!b.allowed(kind, value)) return this.say("This key belongs to the browser. Press another one.");
    const name = kind === "pad" ? buttonName(value, b.family) : keyName(value, b.layout);
    const other = b.owner(kind, value, { id, slot });
    if (other && other.id !== id) {
      this.waiting = null;
      this.show();
      const yes = this.el("button", { type: "button", textContent: "Swap", onclick: () => { b.set(kind, id, slot, value); this.say(`${name}: ${ACTION[id].name}.`); this.show(); } });
      const no = this.el("button", { type: "button", textContent: "Cancel", onclick: () => this.stop("") });
      this.say(`${name} is already used for "${other.name}".`, yes, no);
      yes.focus?.();
      return;
    }
    const given = kind === "keys" ? b.replaces(value) : null;
    b.set(kind, id, slot, value);
    this.stop(`${name}: ${ACTION[id].name}.${given ? ` It no longer opens "${given}".` : ""}`);
  }

  dispose() {
    this.doc.defaultView?.removeEventListener("keydown", this.onKey, true);
    this.waiting = null;
  }
}
