// Universal handheld controller detection & normalization (zero-GC hot path).
//
// Supports:
//  - W3C "standard" gamepads: Xbox One / Series X|S / 360, PlayStation DualSense
//    (PS5) & DualShock 4 (PS4) in Chrome/Edge/Safari/Firefox, Nintendo Switch Pro,
//    Steam Input, 8BitDo, GameSir, ROG Ally / Steam Deck.
//  - Non-standard raw DirectInput / Linux evdev fallbacks (mapping === ""):
//    PS5 DualSense (054c:0ce6 / 0df2), PS4 DualShock 4 (054c:05c4 / 09cc),
//    Logitech F310/F710/Dual Action (046d:c216/c218/c219), legacy Xbox 360 DInput,
//    and generic USB/Bluetooth dual-analog gamepads — while strictly excluding
//    dedicated sim-racing wheels, pedals, shifters, and WebHID rigs.

const clamp01 = (v) => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);
const finite = (v) => (Number.isFinite(v) ? v : 0);

// Dedicated sim-racing hardware that must stay in the multi-device rig binder
// rather than being auto-mapped as a handheld controller.
const WHEEL_ID_RE =
  /fanatec|clubsport|\bcsl\b|podium|\bdd[12]\b|thrustmaster|\bt150\b|\bt248\b|\bt300\b|\bt500\b|\bts-pc\b|\bt-gt\b|\bt818\b|moza|\br[359]\b|\br1[26]\b|\br21\b|simagic|simucube|\bvrs\b|asetek|cammus|heusinkveld|simsonn|simjack|logitech\s*(?:g2[579]|g92[03]|pro\s*racing|driving\s*force|momo)|\bg2[579]\b|\bg92[03]\b|steering\s*wheel|racing\s*wheel|pedals?\b|shifter\b|handbrake\b/i;

const PLAYSTATION_EXPLICIT_RE =
  /\b054c\b|dualsense|dualshock|playstation|\bps[345]\b/i;
const PLAYSTATION_WIRELESS_RE =
  /^\s*wireless\s+controller\b/i;
const XBOX_ID_RE =
  /\b045e\b|xbox|x-box|xinput|\b360\b/i;
const NINTENDO_ID_RE =
  /\b057e\b|nintendo|switch|pro\s+controller|joy-?con/i;
const LOGITECH_DINPUT_RE =
  /\b046d\b.*(?:\bc21[689]\b|dual\s*action|rumblepad|f310|f510|f710)|logitech\s+(?:dual\s*action|rumblepad|gamepad\s+f[357]10)/i;

const GLYPHS = Object.freeze({
  playstation: Object.freeze({
    family: "playstation",
    label: "PlayStation",
    steer: "L-Stick",
    gas: "R2",
    brake: "L2",
    handbrake: "L3",
    shiftDown: "L1",
    shiftUp: "R1",
    camera: "△",
    limiter: "D-pad ↓",
    gearbox: "Setup:",
    boost: "×",
    drs: "R3",
    restart: "Create",
    pause: "Options",
    confirm: "×",
    back: "○",
  }),
  xbox: Object.freeze({
    family: "xbox",
    label: "Xbox",
    steer: "L-Stick",
    gas: "RT",
    brake: "LT",
    handbrake: "LS",
    shiftDown: "LB",
    shiftUp: "RB",
    camera: "Y",
    limiter: "D-pad ↓",
    gearbox: "Setup:",
    boost: "A",
    drs: "RS",
    restart: "View",
    pause: "Menu",
    confirm: "A",
    back: "B",
  }),
  nintendo: Object.freeze({
    family: "nintendo",
    label: "Nintendo",
    steer: "L-Stick",
    gas: "ZR",
    brake: "ZL",
    handbrake: "LS",
    shiftDown: "L",
    shiftUp: "R",
    camera: "X",
    limiter: "D-pad ↓",
    gearbox: "Setup:",
    boost: "B",
    drs: "RS",
    restart: "−",
    pause: "+",
    confirm: "B",
    back: "A",
  }),
  generic: Object.freeze({
    family: "generic",
    label: "Controller",
    steer: "L-Stick",
    gas: "RT/R2",
    brake: "LT/L2",
    handbrake: "LS/L3",
    shiftDown: "LB/L1",
    shiftUp: "RB/R1",
    camera: "Y/△",
    limiter: "D-pad ↓",
    gearbox: "Setup:",
    boost: "A/×",
    drs: "RS/R3",
    restart: "Back",
    pause: "Start",
    confirm: "A/×",
    back: "B/○",
  }),
});

// Every control a player can bind, and where the normalised state keeps it. A half
// stick has a sign; the pause button is missing because it must always work.
const button = (field) => Object.freeze({ field, button: true });
const half = (field, sign) => Object.freeze({ field, sign });
export const BUTTONS = Object.freeze({
  south: button("south"), east: button("east"), west: button("west"), north: button("north"),
  lb: button("lb"), rb: button("rb"), lt: Object.freeze({ field: "brake" }), rt: Object.freeze({ field: "throttle" }),
  ls: button("ls"), rs: button("rs"), view: button("view"),
  dpadUp: button("dpadUp"), dpadDown: button("dpadDown"), dpadLeft: button("dpadLeft"), dpadRight: button("dpadRight"),
  "lx-": half("steerX", -1), "lx+": half("steerX", 1), "ly-": half("steerY", -1), "ly+": half("steerY", 1),
  "rx-": half("rightX", -1), "rx+": half("rightX", 1), "ry-": half("rightY", -1), "ry+": half("rightY", 1),
});

const SHARED_NAMES = {
  dpadUp: "D-pad ↑", dpadDown: "D-pad ↓", dpadLeft: "D-pad ←", dpadRight: "D-pad →",
  "lx-": "L-Stick ←", "lx+": "L-Stick →", "ly-": "L-Stick ↑", "ly+": "L-Stick ↓",
  "rx-": "R-Stick ←", "rx+": "R-Stick →", "ry-": "R-Stick ↑", "ry+": "R-Stick ↓",
};
const BUTTON_NAMES = Object.freeze({
  xbox: { ...SHARED_NAMES, south: "A", east: "B", west: "X", north: "Y", lb: "LB", rb: "RB", lt: "LT", rt: "RT", ls: "LS", rs: "RS", view: "View" },
  playstation: { ...SHARED_NAMES, south: "×", east: "○", west: "□", north: "△", lb: "L1", rb: "R1", lt: "L2", rt: "R2", ls: "L3", rs: "R3", view: "Create" },
  nintendo: { ...SHARED_NAMES, south: "B", east: "A", west: "Y", north: "X", lb: "L", rb: "R", lt: "ZL", rt: "ZR", ls: "LS", rs: "RS", view: "−" },
  generic: { ...SHARED_NAMES, south: "A/×", east: "B/○", west: "X/□", north: "Y/△", lb: "LB/L1", rb: "RB/R1", lt: "LT/L2", rt: "RT/R2", ls: "LS/L3", rs: "RS/R3", view: "Back" },
});

/** The name printed on the controller in the player's hands. */
export function buttonName(name, family = "generic") {
  return name ? (BUTTON_NAMES[family] ?? BUTTON_NAMES.generic)[name] ?? "" : "";
}

/** Identify the controller brand family for dynamic UI prompts & mapping hints. */
export function detectPadFamily(pad) {
  const id = String(pad?.id ?? "");
  if (PLAYSTATION_EXPLICIT_RE.test(id)) return "playstation";
  if (XBOX_ID_RE.test(id)) return "xbox";
  if (NINTENDO_ID_RE.test(id)) return "nintendo";
  if (PLAYSTATION_WIRELESS_RE.test(id)) return "playstation";
  return "generic";
}

/** Human-readable button glyphs matching the active controller family. */
export function padGlyphs(padOrFamily) {
  const fam = typeof padOrFamily === "string" ? padOrFamily : detectPadFamily(padOrFamily);
  return GLYPHS[fam] ?? GLYPHS.generic;
}

/** True when a gamepad looks like a dedicated sim-racing wheel/pedal/shifter
 *  rather than a handheld controller. Standard-mapped pads are always handheld. */
export function isWheelLikePad(pad) {
  if (!pad) return true;
  const id = String(pad.id ?? "");
  if (id.startsWith("WebHID ")) return true;
  if (pad.mapping === "standard") return false;
  if (WHEEL_ID_RE.test(id)) return true;
  const axesLen = pad.axes?.length ?? 0;
  const btnsLen = pad.buttons?.length ?? 0;
  return axesLen < 2 || btnsLen < 8;
}

/** True when a connected Gamepad API device can be driven zero-config as a
 *  handheld controller (standard mapping OR recognized/generic DirectInput pad). */
export function isHandheldPad(pad) {
  return !!(pad && pad.connected && !isWheelLikePad(pad));
}

/** Pick the best connected handheld controller: prefer W3C "standard" pads first,
 *  then fall back to non-standard DirectInput/evdev handheld pads. Zero allocations. */
export function findHandheldPad(pads) {
  if (!pads) return null;
  let fallback = null;
  for (let i = 0; i < pads.length; i++) {
    const g = pads[i];
    if (!g || !g.connected) continue;
    if (g.mapping === "standard" && !String(g.id ?? "").startsWith("WebHID ")) return g;
    if (!fallback && isHandheldPad(g)) fallback = g;
  }
  return fallback;
}

/** Allocate a reusable normalized controller snapshot (zero GC per tick). */
export function createNormalizedPadState() {
  return {
    family: "generic",
    standard: false,
    steerX: 0,
    steerY: 0,
    rightX: 0,
    rightY: 0,
    throttle: 0,
    brake: 0,
    digitalTriggers: false,
    south: false,
    east: false,
    west: false,
    north: false,
    lb: false,
    rb: false,
    view: false,
    menu: false,
    ls: false,
    rs: false,
    dpadUp: false,
    dpadDown: false,
    dpadLeft: false,
    dpadRight: false,
  };
}

// Per-device lightweight axis/trigger capability tracker keyed by pad.id so
// raw DirectInput / Linux evdev triggers that report 0.0 before first touch
// never inject 50% phantom throttle/brake, and real analog triggers stay raw.
const trackerByKey = new Map();
export const padKey = pad => `${pad.index}:${pad.id ?? ""}`;

function getTracker(pad) {
  const key = padKey(pad);
  let t = trackerByKey.get(key);
  if (!t) {
    t = {
      negAxesMask: 0,       // bit i set once axis i has been observed <= -0.75 (unpressed -1..+1 trigger)
      activeAxesMask: 0,    // bit i set once axis i moved while paired digital trigger button pressed
      sawAnalogTrigger: false,
    };
    if (trackerByKey.size > 32) trackerByKey.clear();
    trackerByKey.set(key, t);
  }
  return t;
}

/** A reconnected raw pad can reuse the slot with untouched triggers at zero. */
export function resetPadTrackers(pad) {
  if (pad) trackerByKey.delete(padKey(pad));
  else trackerByKey.clear();
}

const btnPressed = (buttons, idx) => !!(buttons?.[idx]?.pressed);
const btnValue = (buttons, idx) => clamp01(buttons?.[idx]?.value);

/** Decode a Windows DirectInput 8-way POV hat axis (commonly axes[9]).
 *  Neutral sits near +3.285 (or > 1.2 / NaN). Active range is -1.0 (N) to +1.0 (NW). */
export function decodeHatAxis(v, out) {
  if (!Number.isFinite(v) || v < -1.15 || v > 1.15) {
    out.dpadUp = out.dpadDown = out.dpadLeft = out.dpadRight = false;
    return;
  }
  // 8 sectors of 2/7 ≈ 0.2857 around [-1, +1]:
  // -1.000 = N, -0.714 = NE, -0.429 = E, -0.143 = SE,
  // +0.143 = S, +0.429 = SW, +0.714 = W, +1.000 = NW
  const step = Math.round(((v + 1) / 2) * 7);
  out.dpadUp = step === 0 || step === 1 || step === 7;
  out.dpadRight = step === 1 || step === 2 || step === 3;
  out.dpadDown = step === 3 || step === 4 || step === 5;
  out.dpadLeft = step === 5 || step === 6 || step === 7;
}

function readRawTriggerAxis(axes, axisIdx, digitalBtn, tracker) {
  const bit = 1 << axisIdx;
  const raw = axes?.[axisIdx];
  const hasAxis = Number.isFinite(raw);
  if (hasAxis) {
    if (raw <= -0.75) tracker.negAxesMask |= bit;
    else if (digitalBtn?.pressed && Math.abs(raw) > 0.15) tracker.activeAxesMask |= bit;
  }
  const axisUnlocked = hasAxis && ((tracker.negAxesMask & bit) !== 0 || (tracker.activeAxesMask & bit) !== 0);
  if (axisUnlocked) {
    const val = clamp01((raw + 1) * 0.5);
    if (val > 0.02 && val < 0.98) tracker.sawAnalogTrigger = true;
    return val;
  }
  const bv = clamp01(digitalBtn?.value);
  if (bv > 0.02 && bv < 0.98) tracker.sawAnalogTrigger = true;
  return bv;
}

/** Read any supported handheld gamepad (standard OR non-standard DirectInput/evdev)
 *  into a preallocated normalized snapshot. Returns `out`. */
export function readNormalizedPad(pad, out = createNormalizedPadState()) {
  const family = detectPadFamily(pad);
  const axes = pad.axes ?? [];
  const buttons = pad.buttons ?? [];
  const tracker = getTracker(pad);

  out.family = family;
  out.standard = pad.mapping === "standard";
  out.steerX = finite(axes[0]);
  out.steerY = finite(axes[1]);
  out.rightX = 0;
  out.rightY = 0;
  out.throttle = 0;
  out.brake = 0;
  out.digitalTriggers = false;
  out.south = out.east = out.west = out.north = false;
  out.lb = out.rb = out.view = out.menu = out.ls = out.rs = false;
  out.dpadUp = out.dpadDown = out.dpadLeft = out.dpadRight = false;

  // 1. W3C Standard Mapping (Xbox USB/BT, DualSense/DS4 Chrome/Edge/macOS/Firefox, Switch Pro, Steam Input)
  if (out.standard) {
    out.rightX = finite(axes[2]);
    out.rightY = finite(axes[3]);
    out.brake = btnValue(buttons, 6);
    out.throttle = btnValue(buttons, 7);
    if ((out.brake > 0.02 && out.brake < 0.98) || (out.throttle > 0.02 && out.throttle < 0.98)) {
      tracker.sawAnalogTrigger = true;
    }
    out.south = btnPressed(buttons, 0);
    out.east = btnPressed(buttons, 1);
    out.west = btnPressed(buttons, 2);
    out.north = btnPressed(buttons, 3);
    out.lb = btnPressed(buttons, 4);
    out.rb = btnPressed(buttons, 5);
    out.view = btnPressed(buttons, 8);
    out.menu = btnPressed(buttons, 9);
    out.ls = btnPressed(buttons, 10);
    out.rs = btnPressed(buttons, 11);
    out.dpadUp = btnPressed(buttons, 12);
    out.dpadDown = btnPressed(buttons, 13);
    out.dpadLeft = btnPressed(buttons, 14);
    out.dpadRight = btnPressed(buttons, 15);
    // Nintendo Switch Pro / Joy-Con have physically digital ZL/ZR switches even under standard mapping.
    out.digitalTriggers = family === "nintendo" && !tracker.sawAnalogTrigger;
    return out;
  }

  // 2. Non-standard Sony PlayStation (PS5 DualSense / PS4 DualShock 4 in raw DirectInput or Linux evdev)
  if (family === "playstation") {
    const isLinuxEvdev = axes.length === 8 && buttons.length <= 13;
    if (isLinuxEvdev) {
      out.rightX = finite(axes[3]);
      out.rightY = finite(axes[4]);
      out.brake = readRawTriggerAxis(axes, 2, buttons[6], tracker);
      out.throttle = readRawTriggerAxis(axes, 5, buttons[7], tracker);
      out.south = btnPressed(buttons, 0);
      out.east = btnPressed(buttons, 1);
      out.north = btnPressed(buttons, 2);
      out.west = btnPressed(buttons, 3);
      out.lb = btnPressed(buttons, 4);
      out.rb = btnPressed(buttons, 5);
      out.view = btnPressed(buttons, 8);
      out.menu = btnPressed(buttons, 9);
      out.ls = btnPressed(buttons, 11); // 10 is the PS button here
      out.rs = btnPressed(buttons, 12);
      const hx = finite(axes[6]);
      const hy = finite(axes[7]);
      out.dpadLeft = hx < -0.5;
      out.dpadRight = hx > 0.5;
      out.dpadUp = hy < -0.5;
      out.dpadDown = hy > 0.5;
      out.digitalTriggers = !tracker.sawAnalogTrigger && (tracker.negAxesMask & ((1 << 2) | (1 << 5))) === 0;
      return out;
    }
    // Windows DirectInput / macOS raw HID Sony DualSense / DualShock 4:
    // Face buttons: 0=Square, 1=Cross, 2=Circle, 3=Triangle, 4=L1, 5=R1, 6=L2, 7=R2, 8=Create, 9=Options
    // Axes: 0=LX, 1=LY, 2=RX, 3=L2 (-1..+1), 4=R2 (-1..+1), 5=RY, 9=POV Hat
    out.rightX = finite(axes[2]);
    // Once axes 3 and 4 are the triggers, a missing RY is neutral.
    // Reusing the brake for RY would request a stop on brake release.
    out.rightY = axes.length > 4 ? finite(axes[5]) : finite(axes[3]);
    out.brake = axes.length > 4
      ? readRawTriggerAxis(axes, 3, buttons[6], tracker)
      : btnValue(buttons, 6);
    out.throttle = axes.length > 4
      ? readRawTriggerAxis(axes, 4, buttons[7], tracker)
      : btnValue(buttons, 7);
    out.west = btnPressed(buttons, 0);
    out.south = btnPressed(buttons, 1);
    out.east = btnPressed(buttons, 2);
    out.north = btnPressed(buttons, 3);
    out.lb = btnPressed(buttons, 4);
    out.rb = btnPressed(buttons, 5);
    out.view = btnPressed(buttons, 8);
    out.menu = btnPressed(buttons, 9);
    out.ls = btnPressed(buttons, 10);
    out.rs = btnPressed(buttons, 11);
    if (axes.length >= 10) {
      decodeHatAxis(axes[9], out);
    } else if (buttons.length >= 16) {
      out.dpadUp = btnPressed(buttons, 12);
      out.dpadDown = btnPressed(buttons, 13);
      out.dpadLeft = btnPressed(buttons, 14);
      out.dpadRight = btnPressed(buttons, 15);
    }
    out.digitalTriggers = !tracker.sawAnalogTrigger && (tracker.negAxesMask & ((1 << 3) | (1 << 4))) === 0;
    return out;
  }

  // 3. Legacy DirectInput Xbox (5 axes, combined Z trigger on axes[2], Back=6, Start=7)
  if (family === "xbox" && axes.length === 5 && buttons.length <= 12) {
    out.rightX = finite(axes[3]);
    out.rightY = finite(axes[4]);
    const z = finite(axes[2]);
    out.brake = z > 0.01 ? clamp01(z) : 0;
    out.throttle = z < -0.01 ? clamp01(-z) : 0;
    if ((out.brake > 0.02 && out.brake < 0.98) || (out.throttle > 0.02 && out.throttle < 0.98)) {
      tracker.sawAnalogTrigger = true;
    }
    out.south = btnPressed(buttons, 0);
    out.east = btnPressed(buttons, 1);
    out.west = btnPressed(buttons, 2);
    out.north = btnPressed(buttons, 3);
    out.lb = btnPressed(buttons, 4);
    out.rb = btnPressed(buttons, 5);
    out.view = btnPressed(buttons, 6);
    out.menu = btnPressed(buttons, 7);
    out.ls = btnPressed(buttons, 8);
    out.rs = btnPressed(buttons, 9);
    return out;
  }

  // 4. Generic DirectInput / Linux evdev PC Controllers (Logitech F310 D-mode, Switch raw, generic USB pads)
  const id = String(pad.id ?? "");
  const isLogitechDInput = LOGITECH_DINPUT_RE.test(id);
  const isLinuxDualTrig = !isLogitechDInput && axes.length >= 6 && axes.length <= 8;

  if (isLogitechDInput) {
    // Logitech DirectInput diamond: 0=X(west), 1=A(south), 2=B(east), 3=Y(north), 4=LB, 5=RB, 6=LT, 7=RT, 8=Back, 9=Start
    out.west = btnPressed(buttons, 0);
    out.south = btnPressed(buttons, 1);
    out.east = btnPressed(buttons, 2);
    out.north = btnPressed(buttons, 3);
    out.rightX = finite(axes[2]);
    out.rightY = finite(axes[3]);
    out.brake = btnValue(buttons, 6);
    out.throttle = btnValue(buttons, 7);
  } else {
    out.south = btnPressed(buttons, 0);
    out.east = btnPressed(buttons, 1);
    out.west = btnPressed(buttons, 2);
    out.north = btnPressed(buttons, 3);
    if (isLinuxDualTrig && (axes[2] <= -0.75 || axes[5] <= -0.75 || (tracker.negAxesMask & ((1 << 2) | (1 << 5))) !== 0)) {
      out.rightX = finite(axes[3]);
      out.rightY = finite(axes[4]);
      out.brake = readRawTriggerAxis(axes, 2, buttons[6], tracker);
      out.throttle = readRawTriggerAxis(axes, 5, buttons[7], tracker);
    } else if (axes.length >= 6 && (axes[3] <= -0.75 || axes[4] <= -0.75 || (tracker.negAxesMask & ((1 << 3) | (1 << 4))) !== 0)) {
      out.rightX = finite(axes[2]);
      out.rightY = finite(axes[5]);
      out.brake = readRawTriggerAxis(axes, 3, buttons[6], tracker);
      out.throttle = readRawTriggerAxis(axes, 4, buttons[7], tracker);
    } else {
      out.rightX = finite(axes[2]);
      out.rightY = finite(axes[3]);
      out.brake = btnValue(buttons, 6);
      out.throttle = btnValue(buttons, 7);
      if ((out.brake > 0.02 && out.brake < 0.98) || (out.throttle > 0.02 && out.throttle < 0.98)) {
        tracker.sawAnalogTrigger = true;
      }
    }
  }
  out.lb = btnPressed(buttons, 4);
  out.rb = btnPressed(buttons, 5);
  out.view = btnPressed(buttons, 8);
  out.menu = btnPressed(buttons, 9);
  out.ls = btnPressed(buttons, 10);
  out.rs = btnPressed(buttons, 11);

  if (buttons.length >= 16) {
    out.dpadUp = btnPressed(buttons, 12);
    out.dpadDown = btnPressed(buttons, 13);
    out.dpadLeft = btnPressed(buttons, 14);
    out.dpadRight = btnPressed(buttons, 15);
  } else if (axes.length >= 10) {
    decodeHatAxis(axes[9], out);
  } else if (axes.length >= 8) {
    const hx = finite(axes[6]);
    const hy = finite(axes[7]);
    out.dpadLeft = hx < -0.5;
    out.dpadRight = hx > 0.5;
    out.dpadUp = hy < -0.5;
    out.dpadDown = hy > 0.5;
  }

  out.digitalTriggers = !tracker.sawAnalogTrigger && (tracker.negAxesMask === 0);
  return out;
}
