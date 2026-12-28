// Driving with two thumbs. The left half of the screen is a steering pad: where the
// thumb lands is straight ahead, and the way it moves from there is the steering.
// On the right the height of the thumb on Brake and Gas sets how hard they work.
//
// Everything goes through input.setTouch() as plain values. Speed scaling and the
// driving help are added in input.js, where a controller's stick gets them too.
import { usePhone } from "./haptics.js";

const KEY = "sttr-touch";
export const LOCK_PX = 90; // thumb travel from straight ahead to full lock
const DEAD = 0.04;
const TILT_LOCK = 28; // degrees
const STEER = Object.freeze(["thumb", "tilt", "buttons"]);
const HOLDS = Object.freeze(["shiftUp", "shiftDown", "drs", "boost"]);

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/** Steering -1 left .. +1 right for a thumb `dx` pixels from where it landed.
 *  `room`: pixels to the edge of the screen on that side, so that a thumb that lands
 *  close to the edge still reaches full lock. */
export function thumbSteer(dx, room = Infinity) {
  const m = Math.abs(dx) / clamp(room, 40, LOCK_PX);
  return m <= DEAD ? 0 : Math.sign(dx) * Math.min(1, (m - DEAD) / (1 - DEAD));
}

/** Pedal 0.4 .. 1 for a thumb at `y` on a pedal that begins at `top`: full in the
 *  upper fifth and above it, 40 % at the lower edge. */
export function pedalValue(y, top, height) {
  return 1 - 0.6 * clamp(((y - top) / height - 0.2) / 0.75, 0, 1);
}

/** Degrees a device leans to the right as its user sees it, from the angles of a
 *  deviceorientation event and the angle of the screen. */
export function leanOf(beta, gamma, screenAngle = 0) {
  const b = beta * Math.PI / 180, g = gamma * Math.PI / 180, s = screenAngle * Math.PI / 180;
  // The direction "up" seen from the device, then along the screen's own right edge
  const right = -Math.cos(b) * Math.sin(g) * Math.cos(s) - Math.sin(b) * Math.sin(s);
  return -Math.asin(clamp(right, -1, 1)) * 180 / Math.PI;
}

const STYLE = `#race #touchPad{position:absolute;inset:0;display:none;pointer-events:none;z-index:3;zoom:calc(1/var(--hud,1));touch-action:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;font-family:inherit;--l:max(12px,env(safe-area-inset-left));--r:max(12px,env(safe-area-inset-right));--b:max(12px,env(safe-area-inset-bottom))}
#race #touchPad.on{display:block}body.touch-pad #touch{display:none!important}
:is(.reviewing,.photographing,.loading) #race #touchPad{display:none}
#touchPad.away{opacity:0}#touchPad.away *{pointer-events:none!important}
#touchPad .tcSteer{position:absolute;left:0;bottom:0;top:36%;width:min(50%,calc(100% - 236px));pointer-events:auto;touch-action:none}
#touchPad .tcRing{position:absolute;width:196px;height:60px;margin:-30px 0 0 -98px;border-radius:30px;background:#09101d8c;border:1px solid #ffffff3d;pointer-events:none;opacity:.75}
#touchPad .tcRing::before,#touchPad .tcRing::after{position:absolute;top:0;line-height:58px;font-size:20px;color:#ffffffa0;content:"‹";left:14px}#touchPad .tcRing::after{content:"›";left:auto;right:14px}
#touchPad .tcRing i{position:absolute;left:50%;top:9px;width:2px;height:40px;margin-left:-1px;background:#ffffff40}
#touchPad .tcRing b{position:absolute;left:50%;top:50%;width:52px;height:52px;margin:-26px 0 0 -26px;border-radius:50%;background:#e8eef7e0;box-shadow:0 2px 8px #0008;will-change:transform}
#touchPad .tcRing.held{opacity:1;border-color:#ffffff80}
#touchPad .tcPedals{position:absolute;right:var(--r);bottom:var(--b);display:flex;align-items:flex-end;gap:10px;pointer-events:auto;touch-action:none;padding:26px 0 0 14px}
#touchPad .tcPedal{position:relative;box-sizing:border-box;width:96px;height:120px;border:1px solid #ffffff4d;border-radius:12px;overflow:hidden;background:#0b2a22c9;color:#fff;font-size:16px;font-weight:700;display:flex;align-items:flex-end;justify-content:center;padding-bottom:9px;text-shadow:0 1px 3px #000}
#touchPad .tcPedal.brake{width:84px;height:96px;background:#3a1210c9}#touchPad.auto .tcPedal.brake{width:112px;height:120px}#touchPad.auto .tcPedal.gas{display:none}
#touchPad .tcPedal i{position:absolute;inset:0;transform-origin:50% 100%;transform:scaleY(0);background:#1c9a6e}#touchPad .tcPedal.brake i{background:#d13d33}
#touchPad .tcPedal span{position:relative}
#touchPad .tcKeys{position:absolute;right:var(--r);bottom:calc(var(--b) + 134px);display:flex;gap:8px;pointer-events:none}
#touchPad .tcKeys button{pointer-events:auto;box-sizing:border-box;width:72px;height:48px;padding:0;border:1px solid #ffffff4d;border-radius:10px;background:#09101dc9;color:#fff;font:700 14px/1 inherit;font-family:inherit;touch-action:none}
#touchPad .tcKeys button.held{background:#2b6f9c}#touchPad .tcKeys .tcGear{width:52px;font-size:22px}body.gear-auto #touchPad .tcGear{display:none}
#touchPad .tcKeys .tcGear[aria-disabled="true"]{opacity:.55}
#touchPad .tcKeys .tcGear.direction{color:#ffd086;border-color:#ffbe5b}
body.gear-auto #touchPad .tcKeys .tcGear.direction{display:block;position:absolute;top:-52px;right:calc(var(--pad-map,0px) + 4px);width:52px;translate:none}
#touchPad .tcArrows{position:absolute;left:var(--l);bottom:var(--b);display:none;gap:10px;pointer-events:auto;touch-action:none}
#touchPad .tcArrows b{width:88px;height:88px;display:grid;place-items:center;border:1px solid #ffffff4d;border-radius:12px;background:#09101dc9;color:#fff;font-size:26px}#touchPad .tcArrows b.held{background:#2b6f9c}
#touchPad.buttons .tcArrows{display:flex}#touchPad.buttons .tcSteer,#touchPad.tilt .tcSteer{display:none}
#touchPad .tcTilt{position:absolute;left:var(--l);bottom:var(--b);display:none;pointer-events:none}#touchPad.tilt .tcTilt{display:block}#touchPad .tcTilt .tcRing{position:relative;margin:0}
#touchPad .tcNote{position:absolute;left:50%;top:44%;transform:translateX(-50%);max-width:86%;padding:9px 16px;border-radius:8px;background:#09101dde;border:1px solid #ffffff3d;color:#fff;font-size:15px;text-align:center}
/* Two equal thumb areas in narrow browsers without orientation lock. */
@media (max-width:600px) and (orientation:portrait), (max-width:500px) {
  #race #touchPad{--lane:calc((100% - var(--l) - var(--r) - 12px)/2);--travel:clamp(25px,calc(25vw - 42px),70px)}
  #touchPad .tcSteer{width:calc(var(--lane) + var(--l))}
  #touchPad .tcRing{width:clamp(104px,calc(50vw - 24px),196px);margin-left:clamp(-98px,calc(12px - 25vw),-52px)}
  #touchPad .tcSteer .tcRing:not(.held){left:calc((100% + var(--l))/2)!important}
  #touchPad :is(.tcArrows,.tcKeys,.tcPedals){width:var(--lane);gap:8px}
  #touchPad .tcKeys{display:grid;grid-template-columns:1fr 1fr;bottom:calc(var(--b) + 104px)}
  #touchPad .tcKeys button,#touchPad .tcKeys .tcGear{width:100%}
  #touchPad .tcPedals{box-sizing:border-box;padding:8px 0 0}
  #touchPad .tcPedal,#touchPad .tcArrows b{flex:1;min-width:0;height:92px}
  #touchPad .tcPedal.brake{height:84px}
  #touchPad.auto .tcPedal.brake{height:92px}
}`;

const SETTINGS_STYLE = `.touchSet .row label{flex:1}.touchSet .tiltRow[hidden]{display:none}`;

export class TouchControls {
  constructor(input, store = null) {
    this.input = input;
    this.store = store;
    this.root = null;
    this.set = this.read();
    // One object for every event: nothing to collect while driving
    this.value = { steer: 0, throttle: 0, brake: 0, shiftUp: false, shiftDown: false, drs: false, boost: false, autoGas: this.set.autoGas };
    this.steerId = this.pedalId = this.arrowId = null;
    this.x0 = this.room = this.roomRight = 0;
    this.pedal = null;
    this.held = new Map(); // pointer -> the small button it holds
    this.arrow = null;
    this.tiltOn = false;
    this.lean = 0;
    this.onTilt = (e) => this.tilt(e);
    this.buzzUntil = 0;
    this.wantAwake = false;
  }

  // ---- settings ---------------------------------------------------------------
  read() {
    let saved = null;
    try { saved = JSON.parse(this.store?.get(KEY) ?? "null"); } catch { /* damaged: the standard way */ }
    return {
      steer: STEER.includes(saved?.steer) ? saved.steer : "thumb",
      autoGas: saved?.autoGas === true,
      buzz: saved?.buzz !== false,
      centre: Number.isFinite(saved?.centre) ? clamp(saved.centre, -45, 45) : 0,
      turned: saved?.turned === true,
    };
  }

  change(patch) {
    Object.assign(this.set, patch);
    this.store?.set(KEY, JSON.stringify(this.set));
    this.input.releaseTouch();
    this.value.autoGas = this.set.autoGas && !this.reversing;
    if (this.set.steer !== "tilt") this.stopTilt();
    this.dress();
  }

  // ---- the controls on the screen ----------------------------------------------
  /** Fills `root` (#touchPad). They appear on touch screens, elsewhere with the
   *  first touch. Calling it again changes nothing. */
  mount(root) {
    if (!root || this.root === root) return this;
    this.root = root;
    const doc = root.ownerDocument, win = this.win = doc.defaultView;
    const el = (tag, cls, ...kids) => { const e = doc.createElement(tag); if (cls) e.className = cls; e.append(...kids); return e; };
    const ring = () => el("div", "tcRing", el("i"), el("b"));
    this.zone = el("div", "tcSteer", (this.ring = ring()));
    this.tiltBox = el("div", "tcTilt", (this.tiltRing = ring()));
    this.arrows = el("div", "tcArrows", el("b", "", "◀"), el("b", "", "▶"));
    const pedal = (cls, text) => el("div", `tcPedal ${cls}`, el("i"), el("span", "", text));
    this.brakeEl = pedal("brake", "Brake");
    this.gasEl = pedal("gas", "Gas");
    this.pedals = el("div", "tcPedals", this.brakeEl, this.gasEl);
    const key = (id, text, name, cls = "") => { const b = el("button", cls, text); b.type = "button"; b.dataset.hold = id; b.setAttribute("aria-label", name); return b; };
    this.keysEl = el("div", "tcKeys", key("shiftDown", "−", "Gear down", "tcGear"), key("shiftUp", "+", "Gear up", "tcGear"), key("drs", "Wing", "Open both wings"), key("boost", "Boost", "Battery boost"));
    [this.downEl, this.upEl] = this.keysEl.children;
    this.note = el("div", "tcNote");
    this.note.hidden = true;
    root.replaceChildren(el("style", "", STYLE), this.zone, this.tiltBox, this.arrows, this.keysEl, this.pedals, this.note);

    this.wire(this.zone, "steerId", (e) => this.steerDown(e), (e) => this.steerMove(e), (e) => this.steerUp(e));
    this.wire(this.pedals, "pedalId", (e) => this.pedalDown(e), (e) => this.pedalMove(e), (e) => this.pedalUp(e));
    this.wire(this.arrows, "arrowId", (e) => this.arrowDown(e), (e) => this.arrowMove(e), (e) => this.arrowTo(null, e));
    // Rotating moves each pedal. Release old captures before sampling new ones.
    win.matchMedia?.("(orientation: portrait)")?.addEventListener?.("change", () => this.input.releaseTouch());
    for (const b of this.keysEl.children) {
      b.addEventListener("pointerdown", (e) => { this.grab(b, e); this.held.set(e.pointerId, b.dataset.hold); this.holdKeys(e); this.report(b.dataset.hold, true, e); });
      const up = (e) => { if (this.held.delete(e.pointerId)) { this.holdKeys(e); this.report(b.dataset.hold, false, e); } };
      for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) b.addEventListener(type, up);
    }
    root.addEventListener("contextmenu", (e) => e.preventDefault());
    doc.getElementById("drive")?.addEventListener("click", () => this.fullScreen());

    usePhone(this);
    if (win.matchMedia?.("(pointer:coarse)").matches) this.show();
    else win.addEventListener("pointerdown", this.first = (e) => { if (e.pointerType === "touch") { win.removeEventListener("pointerdown", this.first, true); this.show(); } }, true);
    this.dress();
    return this;
  }

  get shown() { return !!this.root?.classList.contains("on"); }

  show() {
    this.root.classList.add("on");
    this.root.ownerDocument.body.classList.add("touch-pad");
    if (this.set.steer === "tilt") this.startTilt();
  }

  /** The device that drives has changed: a controller on a phone hides the pad. */
  follow(device) { this.root?.classList.toggle("away", device === "pad" || device === "wheel"); }

  // Automatic gears still need an explicit direction button. Keep the
  // normal Wing and Boost controls in place and use the manual shift row.
  direction(reversing, ready) {
    if (!this.root || (this.reversing === reversing && this.ready === ready)) return;
    this.reversing = reversing;
    this.ready = ready;
    const back = !reversing && ready, first = reversing && ready;
    this.downEl.textContent = back ? "R" : "−";
    this.downEl.setAttribute("aria-label", back ? "Select reverse" : "Gear down");
    this.downEl.classList.toggle("direction", back);
    this.upEl.textContent = first ? "1" : "+";
    this.upEl.setAttribute("aria-label", first ? "Select first gear" : reversing ? "Stop before selecting first" : "Gear up");
    this.upEl.classList.toggle("direction", first);
    this.upEl.setAttribute("aria-disabled", String(reversing && !first));
    const auto = this.set.autoGas && !reversing;
    if (auto === this.value.autoGas) return;
    this.value.autoGas = auto;
    this.root.classList.toggle("auto", auto);
    // Gas reappears beside Brake in R. A finger already on the wider
    // automatic brake stays on that pedal until lifted.
    if (this.pedal === "brake") this.keepBrake = true;
    if (this.input.touchLive) {
      if (this.set.steer === "buttons") this.press();
      else this.send();
    }
  }

  dress() {
    const { root, set } = this;
    if (!root) return;
    for (const mode of STEER) root.classList.toggle(mode, set.steer === mode);
    root.classList.toggle("auto", this.value.autoGas);
    this.rest();
    this.fill(this.gasEl, 0);
    this.fill(this.brakeEl, 0);
  }

  /** The ring waits where a thumb usually lands. */
  rest() {
    this.ring.classList.remove("held");
    this.ring.style.left = "clamp(110px,34%,180px)";
    this.ring.style.top = "auto";
    this.ring.style.bottom = "calc(var(--b) + 8px)";
    this.knob(this.ring, 0);
  }

  knob(ring, steer) { ring.lastElementChild.style.transform = `translateX(calc(${steer.toFixed(4)} * var(--travel,70px)))`; }
  fill(pedal, v) { pedal.firstElementChild.style.transform = `scaleY(${v.toFixed(3)})`; }

  grab(el, e) {
    e.preventDefault();
    try { el.setPointerCapture(e.pointerId); } catch { /* a pointer that has gone already */ }
  }

  /** One pointer at a time per area; it stays with the area wherever it slides. */
  wire(el, id, down, move, up) {
    el.addEventListener("pointerdown", (e) => {
      if (this[id] !== null) return;
      this.grab(el, e);
      this[id] = e.pointerId;
      down(e);
    });
    el.addEventListener("pointermove", (e) => { if (e.pointerId === this[id]) move(e); });
    const end = (e) => { if (e.pointerId === this[id]) { this[id] = null; up(e); } };
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) el.addEventListener(type, end);
  }

  send(e) {
    this.value.at = e && Number.isFinite(e.timeStamp) ? e.timeStamp : undefined;
    this.input.setTouch(this.value);
  }
  report(name, down, e) { this.input.onBehaviorKey?.(name, down, e?.isTrusted !== false, e && Number.isFinite(e.timeStamp) ? e.timeStamp : performance.now()); }

  // ---- steering with the thumb --------------------------------------------------
  steerDown(e) {
    const box = this.zone.getBoundingClientRect();
    this.x0 = e.clientX;
    this.room = e.clientX - box.left - 8;
    this.roomRight = box.width < 2 * LOCK_PX ? box.right - e.clientX : Infinity;
    const s = this.ring.style;
    s.left = `${(e.clientX - box.left).toFixed(0)}px`;
    s.top = `${(e.clientY - box.top).toFixed(0)}px`;
    s.bottom = "auto";
    this.ring.classList.add("held");
    this.report("steer", true, e);
    this.steerMove(e);
  }
  steerMove(e) {
    const dx = e.clientX - this.x0;
    this.value.steer = thumbSteer(dx, dx < 0 ? this.room : this.roomRight);
    this.knob(this.ring, this.value.steer);
    this.send(e);
  }
  steerUp(e) {
    this.value.steer = 0;
    this.rest();
    this.report("steer", false, e);
    this.send(e);
  }

  // ---- pedals: sliding from one to the other changes the pedal ---------------------
  pedalDown(e) {
    this.keepBrake = false;
    this.gasBox = this.gasEl.getBoundingClientRect();
    this.brakeBox = this.brakeEl.getBoundingClientRect();
    this.pedalMove(e);
  }
  pedalMove(e) {
    const { gasBox, brakeBox, value } = this;
    // Keep holding the pedal across the gap until the finger reaches its neighbour.
    const boundary = this.pedal === "gas" ? brakeBox.right : this.pedal === "brake" ? gasBox.left : (brakeBox.right + gasBox.left) / 2;
    const gas = !value.autoGas && !this.keepBrake && e.clientX > boundary;
    const pedal = gas ? "gas" : "brake", box = gas ? gasBox : brakeBox;
    if (pedal !== this.pedal) {
      if (this.pedal) this.report(this.pedal, false, e);
      this.report(pedal, true, e);
      this.pedal = pedal;
    }
    const v = this.set.steer === "buttons" ? 1 : pedalValue(e.clientY, box.top, box.height);
    value.throttle = gas ? v : 0;
    value.brake = gas ? 0 : v;
    this.fill(this.gasEl, value.throttle);
    this.fill(this.brakeEl, value.brake);
    if (this.set.steer === "buttons") this.press(e);
    else this.send(e);
  }
  pedalUp(e) {
    if (this.pedal) this.report(this.pedal, false, e);
    this.pedal = null;
    this.value.throttle = this.value.brake = 0;
    this.fill(this.gasEl, 0);
    this.fill(this.brakeEl, 0);
    if (this.set.steer === "buttons") this.press(e);
    else this.send(e);
  }

  // ---- arrow buttons: the same as keys, with the smoothing that keys get ----------------
  arrowDown(e) {
    const [left, right] = this.arrows.children;
    this.arrowMid = (left.getBoundingClientRect().right + right.getBoundingClientRect().left) / 2;
    this.arrowMove(e);
  }
  arrowMove(e) { this.arrowTo(e.clientX < this.arrowMid ? "steerLeft" : "steerRight", e); }
  arrowTo(way, e) {
    if (way === this.arrow) return;
    if (this.arrow) this.report(this.arrow, false, e);
    if (way) this.report(way, true, e);
    this.arrow = way;
    this.arrows.children[0].classList.toggle("held", way === "steerLeft");
    this.arrows.children[1].classList.toggle("held", way === "steerRight");
    this.press(e);
  }
  press(e) {
    const v = this.value;
    this.input.touchKeys(this.arrow, v.throttle > 0, v.brake > 0, v.autoGas, e?.timeStamp);
  }

  holdKeys(e) {
    const v = this.value;
    for (const id of HOLDS) v[id] = false;
    for (const id of this.held.values()) v[id] = true;
    for (const b of this.keysEl.children) b.classList.toggle("held", v[b.dataset.hold]);
    this.input.touchButtons(v.shiftUp, v.shiftDown, v.drs, v.boost, e?.timeStamp);
  }

  /** input.js lets go of everything, for example at a pause: fingers that still
   *  rest on the screen count again when they touch it anew. */
  drop() {
    this.steerId = this.pedalId = this.arrowId = this.pedal = this.arrow = null;
    this.held?.clear();
    const v = this.value;
    if (!v) return;
    v.steer = v.throttle = v.brake = 0;
    for (const id of HOLDS) v[id] = false;
    if (!this.root) return;
    this.dress();
    for (const b of [...this.keysEl.children, ...this.arrows.children]) b.classList.remove("held");
  }

  // ---- steering by leaning the phone -----------------------------------------------------
  /** Needs a tap on some phones. Resolves to true when the sensor may be read. */
  async askTilt() {
    const Sensor = this.win?.DeviceOrientationEvent ?? globalThis.DeviceOrientationEvent;
    if (!Sensor) return false;
    try { if (typeof Sensor.requestPermission === "function" && await Sensor.requestPermission() !== "granted") return false; } catch { return false; }
    this.change({ steer: "tilt" });
    if (this.shown) this.startTilt();
    return true;
  }
  startTilt() {
    if (this.tiltOn || !this.win) return;
    this.tiltOn = true;
    this.win.addEventListener("deviceorientation", this.onTilt);
  }
  stopTilt() {
    if (!this.tiltOn) return;
    this.tiltOn = false;
    this.win.removeEventListener("deviceorientation", this.onTilt);
  }
  tilt(e) {
    if (!Number.isFinite(e.beta) || !Number.isFinite(e.gamma)) return;
    const now = leanOf(e.beta, e.gamma, this.win.screen?.orientation?.angle ?? this.win.orientation ?? 0);
    this.lean += (now - this.lean) * 0.45; // a hand trembles, a wheel does not
    const m = (this.lean - this.set.centre) / TILT_LOCK, size = Math.abs(m);
    this.value.steer = size <= DEAD ? 0 : Math.sign(m) * Math.min(1, (size - DEAD) / (1 - DEAD));
    this.knob(this.tiltRing, this.value.steer);
    // Leaning alone does not take the car from another device
    if (this.input.touchLive) this.send(e);
  }
  setCentre() { this.change({ centre: clamp(this.lean, -45, 45) }); }

  // ---- a phone's own extras -------------------------------------------------------
  /** With the tap on Drive: whole screen, held sideways. Every part may be refused
   *  by the phone, and the game goes on without it. A laptop keeps its window. */
  async fullScreen() {
    if (!this.shown || !this.win.matchMedia?.("(pointer:coarse)").matches) return;
    const doc = this.root.ownerDocument;
    try { if (!doc.fullscreenElement) await doc.documentElement.requestFullscreen?.({ navigationUI: "hide" }); } catch { /* not allowed here */ }
    try { await this.win.screen.orientation?.lock?.("landscape"); } catch { /* not allowed here */ }
    if (!this.set.turned && this.win.innerHeight > this.win.innerWidth) {
      this.set.turned = true;
      this.store?.set(KEY, JSON.stringify(this.set));
      this.say("Turn your phone for a wider view");
    }
  }
  /** Keep the screen lit while driving: a thumb that rests is no activity to a phone. */
  async awake(on) {
    if (this.wantAwake === on) return;
    this.wantAwake = on;
    if (!on) {
      const lock = this.lock;
      this.lock = null;
      try { await lock?.release(); } catch { /* gone already */ }
      return;
    }
    if (!this.shown || this.lock) return;
    try {
      const lock = await this.win.navigator.wakeLock?.request("screen");
      if (!lock) return;
      if (!this.wantAwake) return void lock.release();
      this.lock = lock;
      lock.addEventListener?.("release", () => { if (this.lock === lock) this.lock = null; });
    } catch { /* low battery */ }
  }
  say(text, ms = 5000) {
    this.note.textContent = text;
    this.note.hidden = false;
    clearTimeout(this.noteTimer);
    this.noteTimer = setTimeout(() => { this.note.hidden = true; }, ms);
  }
  /** Short vibration, asked for by haptics.js. A longer one is never cut short. */
  buzz(ms, now = performance.now()) {
    if (!this.set.buzz || !this.shown || !this.input.touchLive || now < this.buzzUntil) return false;
    const nav = this.win.navigator;
    if (typeof nav.vibrate !== "function") return false;
    this.buzzUntil = now + ms + 45;
    try { return nav.vibrate(ms); } catch { return false; }
  }

  // ---- Setup > Controls ---------------------------------------------------------------
  /** The rows for touch screens, or nothing where no touch screen is known. */
  settings(root) {
    const doc = root.ownerDocument, box = doc.createElement("div");
    box.className = "touchSet";
    box.hidden = !this.shown && !doc.defaultView?.matchMedia?.("(any-pointer:coarse)").matches;
    const row = (text, small, field) => {
      const r = doc.createElement("div"), label = doc.createElement("label");
      r.className = "row";
      label.textContent = text;
      if (small) { const s = doc.createElement("small"); s.textContent = small; label.append(s); }
      if (field.id) label.htmlFor = field.id;
      r.append(label, field);
      return r;
    };
    const check = (id, key) => { const c = doc.createElement("input"); c.type = "checkbox"; c.id = id; c.checked = this.set[key]; c.addEventListener("change", () => this.change({ [key]: c.checked })); return c; };
    const choice = doc.createElement("select");
    choice.id = "touchSteer";
    for (const [value, text] of [["thumb", "Thumb"], ["tilt", "Lean the phone"], ["buttons", "Arrow buttons"]]) choice.append(new (doc.defaultView.Option)(text, value));
    choice.value = this.set.steer;
    const centre = doc.createElement("button");
    centre.type = "button";
    centre.textContent = "Set centre";
    centre.onclick = () => { this.setCentre(); centre.textContent = "Centre set"; };
    const tiltRow = row("Straight ahead", "Hold the phone as you like to drive, then tap", centre);
    tiltRow.classList.add("tiltRow");
    tiltRow.hidden = this.set.steer !== "tilt";
    const status = doc.createElement("div");
    status.className = "row sub";
    status.setAttribute("role", "status");
    choice.addEventListener("change", async () => {
      status.textContent = "";
      if (choice.value !== "tilt") this.change({ steer: choice.value });
      else if (!await this.askTilt()) { status.textContent = "This device does not share its motion sensor."; choice.value = this.set.steer; }
      tiltRow.hidden = this.set.steer !== "tilt";
      centre.textContent = "Set centre";
    });
    const h = doc.createElement("h3"), style = doc.createElement("style");
    h.textContent = "Touch screen";
    style.textContent = SETTINGS_STYLE;
    box.append(style, h, row("Steering", "Thumb: anywhere on the left half", choice), tiltRow,
      row("Automatic gas", "Forward only. Tap R at rest, then press Gas. Brake to show 1.", check("touchAutoGas", "autoGas")), row("Vibration", "Kerbs and locked wheels", check("touchBuzz", "buzz")), status);
    root.append(box);
    return box;
  }
}
