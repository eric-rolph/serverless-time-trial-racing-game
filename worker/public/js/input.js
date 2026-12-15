// Input: keyboard fallback, zero-config standard controllers, and multi-device
// wheel rigs via per-channel calibration. Sim rigs are several USB devices
// (wheel base, pedals, handbrake...) — each channel binds to ITS OWN device:
// detection scans the axes of EVERY connected gamepad and picks whichever
// (device, axis) moved the most. Bindings persist by device id string, so a
// steering wheel, Heusinkveld pedals, and a handbrake all coexist.
//
// Browser quirk: a device only appears in navigator.getGamepads() after you
// interact with it once (press/turn it) — the setup panel says so.

import { cancelButtonCapture, readReportBit, startButtonCapture } from "./hid-input.js";

const CAL_KEY = "sttr-input-cal-v2"; // v1 was single-device; ignored on load
const STEER_KEY = "sttr-steer-settings";
// kTuning in vehicle.c: ±30° of front steer at a 13:1 steering ratio.
export const RIM_LOCK_DEG = 30 * 13;
const finiteRange = (value, min, max, fallback) =>
  Number.isFinite(value) && value >= min && value <= max ? value : fallback;

function steeringOptions() {
  let s;
  try { s = JSON.parse(localStorage.getItem(STEER_KEY)); } catch { /* reset malformed settings */ }
  return {
    sign2: true,
    invert: !!s?.sign2 && !!s.invert,
    sensitivity: finiteRange(s?.sensitivity, 0.4, 2.6, 1),
    range: finiteRange(s?.range, 180, 2520, 0), // 0 preserves legacy sensitivity
    deadZone: finiteRange(s?.deadZone, 0, 0.1, 0),
    brakeStart: finiteRange(s?.brakeStart, 0, 0.2, 0),
    brakeEnd: finiteRange(s?.brakeEnd, 0.5, 1, 1),
  };
}
const KB_ASSIST_KEY = "sttr-kb-assist";
const DRIVE_KEYS = new Set(["KeyW", "KeyA", "KeyS", "KeyD", "KeyQ", "KeyE", "Space",
  "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "ShiftLeft", "ShiftRight"]);
const GEARBOX_KEY = "sttr-shift-mode"; // "auto" | "manual" (absent = auto, the default; key shared with the HUD's fallback read)
const DEFAULT_KB_ASSIST = {
  enabled: true, speedSteer: true, stability: true, traction: true, abs: true, response: 1, keyboardOnly: false,
};

function keyboardOptions(saved) {
  const options = { ...DEFAULT_KB_ASSIST };
  for (const key of ["enabled", "speedSteer", "stability", "traction", "abs", "keyboardOnly"]) {
    if (typeof saved?.[key] === "boolean") options[key] = saved[key];
  }
  options.response = finiteRange(saved?.response, 0.6, 1.5, 1);
  return options;
}

const moveToward = (current, target, delta) =>
  current + Math.max(-delta, Math.min(delta, target - current));
const bounded = (x, limit) => Math.max(-limit, Math.min(limit, x));
const finite = v => Number.isFinite(v) ? v : 0;
const pedalStep = (value, target, rise, release, dt) =>
  moveToward(value, target, (value < target ? rise : release) * dt);

// Integrate pressure up to the driver's request. The slip error determines
// the rate of application or release. Damping the rise in slip prevents
// repeated lock and spin while the simulated contact patch is catching up.
function limitPedal(value, demand, step, release, dt) {
  return Math.max(0, Math.min(demand, value + Math.max(-release * dt, step)));
}

// Axis channels (per-device analog detect). Shifter buttons ("shiftUp" /
// "shiftDown") live in the same calibration blob but bind (reportId, byte,
// bit) via hid-input's capture flow, not an axis.
export const CHANNELS = ["steer", "throttle", "brake", "handbrake"];

// Input flags bitfield per CONTRACTS §2. The kernel EDGE-DETECTS bits 1/2
// (DRIVETRAIN.md §1) — the client reports held button state as-is; a rising
// edge in the log is one shift request.
const FLAG_HANDBRAKE = 1;
const FLAG_SHIFT_UP = 2;
const FLAG_SHIFT_DOWN = 4;

// Client auto-shifter (DRIVETRAIN.md §6): emits the same logged shift bits
// from sim_rpm()/sim_gear() thresholds — still just input, replay-honest.
// GEAR_RATIOS mirrors the kernel's table (DRIVETRAIN.md §6.5 item 2; index
// 1..6, [0] = |reverse|) so a doomed downshift (matched rpm past the kernel's
// 7800 refuse line) is skipped instead of spamming refused requests.
const GEAR_RATIOS = [9.8, 9.8, 7.9, 6.06, 4.77, 3.75, 2.95];
const AUTO_UP_RPM = 7200;
const AUTO_DOWN_RPM = 3800;
const AUTO_MATCH_LIMIT_RPM = 7600; // mirror of the kernel's 7800, with margin
const AUTO_PULSE_S = 0.02; // bit held ~8 ticks — one clean rising edge
const AUTO_COOLDOWN_S = 0.25; // > the 120 ms downshift engagement; hysteresis

export class Input {
  constructor() {
    this.keys = new Set();
    this.pendingKeys = [];
    this.resetSmoothing();
    this.cal = null; // { steer: {id, axis, rest, ext}, throttle: {...}, ... }
    try {
      const stored = JSON.parse(localStorage.getItem(CAL_KEY) ?? "null");
      if (stored && Object.values(stored).every((c) => typeof c?.id === "string")) this.cal = stored;
    } catch {
      /* corrupted -> recalibrate */
    }
    this.calibrating = null;
    this.onCalDone = null;
    this.steerSettings = steeringOptions();
    // Keyboard driving assist: speed-sensitive lock + slip stability + TC + ABS
    // (shaping runs purely before quantize(), keeping replays 100% honest).
    try {
      this.kbAssist = keyboardOptions(JSON.parse(localStorage.getItem(KB_ASSIST_KEY)));
    } catch {
      this.kbAssist = { ...DEFAULT_KB_ASSIST };
    }
    // Gearbox mode: AUTO by default; mapping a wheel shifter flips the
    // profile to MANUAL (DRIVETRAIN §6 — wheel users shift for themselves).
    this.gearAuto = (localStorage.getItem(GEARBOX_KEY) ?? "auto") !== "manual";
    this.simHandle = null; // attachSim(), or discovered via globalThis.__sttr.sim
    this.onGearMode = null; // optional hook(msg); default announce = #statusText
    addEventListener("keydown", (e) => {
      if (e.target.closest?.("input,textarea,select,dialog") || e.altKey || e.ctrlKey || e.metaKey) return; // typing in a field, not driving
      if (e.repeat || globalThis.document?.body?.classList.contains("reviewing")) return;
      if (e.code === "KeyG") this.setGearMode(!this.gearAuto);
      this.queueKey(e, true);
    });
    addEventListener("keyup", (e) => this.queueKey(e, false));
    this.wireGearPanel();
  }

  // Use event time on the same performance clock as requestAnimationFrame.
  // A press AND release between two rendered frames should still reach the
  // physics ticks in between. Touch controls continue to update keys directly.
  queueKey({code, timeStamp}, down) {
    if (!DRIVE_KEYS.has(code)) return;
    const at = Number.isFinite(timeStamp) && timeStamp <= performance.now() + 1000
      ? timeStamp : performance.now();
    this.pendingKeys.push({code, down, at});
  }

  resetSmoothing() {
    this.kFine = false;
    this.kSteer = this.kThrottle = this.kBrake = this.kCounterEnv = 0;
    this.kTcEnv = this.kAbsEnv = 1;
    this.kFrontTrim = this.kYawTrim = 0;
    this.kPriorRear = this.kPriorFront = 0;
    this.kThrottleDemand = this.kBrakeDemand = 0;
    this.autoPulseBits = this.autoPulseT = this.autoCooldown = 0;
  }

  releaseControls() {
    this.keys.clear();
    if (this.pendingKeys) this.pendingKeys.length = 0;
    this.resetSmoothing();
  }

  /** Gearbox mode as the HUD consumes it (app.js shiftModeLabel). */
  get shiftMode() {
    return this.gearAuto ? "auto" : "manual";
  }

  /** Give the auto-shifter its rpm/gear source (the live player sim). Falls
   *  back to the window.__sttr debug handle when never called. */
  attachSim(sim) {
    this.simHandle = sim;
  }

  sim() {
    return this.simHandle ?? globalThis.__sttr?.sim ?? null;
  }

  /** Engine rpm — null when unattached or on a pre-1.4 wasm (auto-shifter
   *  then stays silent; the 1st-gear fallback still drives). */
  simRpm() {
    const s = this.sim();
    if (!s) return null;
    if (typeof s.rpm === "function") return s.rpm();
    return s.e?.sim_rpm ? s.e.sim_rpm() : null;
  }

  /** Current gear (0 = R, 1..6) — null when unavailable. */
  simGear() {
    const s = this.sim();
    if (!s) return null;
    if (typeof s.gear === "function") return s.gear();
    return s.e?.sim_gear ? s.e.sim_gear() : null;
  }

  setGearMode(auto, note) {
    this.gearAuto = !!auto;
    localStorage.setItem(GEARBOX_KEY, this.gearAuto ? "auto" : "manual");
    const box = typeof document !== "undefined" ? document.getElementById("autoGear") : null;
    if (box) box.checked = this.gearAuto;
    const msg = note ?? (this.gearAuto ? "gearbox: AUTO — G for manual" : "gearbox: MANUAL — Q down / E up, G for auto");
    if (this.onGearMode) this.onGearMode(msg);
    else {
      const st = typeof document !== "undefined" ? document.getElementById("statusText") : null;
      if (st) {
        st.textContent = msg;
        st.className = "info";
      }
    }
  }

  /** Held shift-button state across all sources: keyboard Q/E, standard-pad
   *  LB(4)/RB(5), and mapped wheel-shifter HID bits. Momentary state only —
   *  edge detection is the kernel's job (DRIVETRAIN §1). */
  readShiftBits(pads) {
    let up = this.keys.has("KeyE");
    let down = this.keys.has("KeyQ");
    if (this.kbAssist?.keyboardOnly) return (up ? FLAG_SHIFT_UP : 0) | (down ? FLAG_SHIFT_DOWN : 0);
    const std = pads.find((g) => g.mapping === "standard");
    if (std) {
      down ||= std.buttons[4]?.pressed ?? false;
      up ||= std.buttons[5]?.pressed ?? false;
    }
    if (!up && this.cal?.shiftUp) up = readReportBit(this.cal.shiftUp);
    if (!down && this.cal?.shiftDown) down = readReportBit(this.cal.shiftDown);
    return (up ? FLAG_SHIFT_UP : 0) | (down ? FLAG_SHIFT_DOWN : 0);
  }

  /** Auto-gearbox: pulse a shift bit when sim_rpm crosses the thresholds.
   *  Pure input-side sugar — the pulses land in the same quantized log as a
   *  human press, so replays are identical by construction. Hysteresis =
   *  wide up/down gap + a cooldown longer than any shift in progress. */
  autoShiftBits(dtSec) {
    this.autoCooldown = Math.max(0, this.autoCooldown - dtSec);
    if (this.autoPulseT > 0) {
      this.autoPulseT -= dtSec;
      return this.autoPulseBits;
    }
    if (!this.gearAuto || this.autoCooldown > 0) return 0;
    const rpm = this.simRpm();
    const gear = this.simGear();
    if (rpm === null || gear === null || gear < 1) return 0; // no sim / old wasm / reverse is the driver's call
    let bits = 0;
    if (gear < 6 && rpm >= AUTO_UP_RPM) bits = FLAG_SHIFT_UP;
    else if (
      gear > 1 &&
      rpm <= AUTO_DOWN_RPM &&
      (rpm * GEAR_RATIOS[gear - 1]) / GEAR_RATIOS[gear] <= AUTO_MATCH_LIMIT_RPM
    ) {
      bits = FLAG_SHIFT_DOWN;
    }
    if (bits) {
      this.autoPulseBits = bits;
      this.autoPulseT = AUTO_PULSE_S;
      this.autoCooldown = AUTO_COOLDOWN_S;
    }
    return bits;
  }

  /** Wire the config-panel gearbox controls this module owns (checkbox +
   *  shifter capture-to-map buttons). No-ops when the panel isn't in the DOM
   *  (tests, tools). */
  wireGearPanel() {
    if (typeof document === "undefined") return;
    const $ = (id) => document.getElementById(id);
    const msg = (t) => {
      const el = $("calMsg");
      if (el) el.textContent = t;
    };
    const box = $("autoGear");
    if (box) {
      box.checked = this.gearAuto;
      box.addEventListener("change", () => this.setGearMode(box.checked));
    }
    const refresh = () => {
      for (const ch of ["shiftUp", "shiftDown"]) {
        const label = $(ch === "shiftUp" ? "bindShiftUp" : "bindShiftDown");
        const btn = $(ch === "shiftUp" ? "mapShiftUp" : "mapShiftDown");
        const c = this.cal?.[ch];
        if (label) {
          label.textContent = c
            ? `${c.id.replace("WebHID ", "").slice(0, 22)} — report ${c.reportId}, byte ${c.byte}, bit ${c.bit}`
            : "not bound";
        }
        if (btn) btn.textContent = c ? "re-map" : "map";
      }
    };
    this.refreshShiftUI = refresh; // clearCalibration() re-renders through this
    refresh();
    const wire = (btnId, ch, name) => {
      $(btnId)?.addEventListener("click", () => {
        cancelButtonCapture();
        clearTimeout(this.mapPromptTimer);
        clearTimeout(this.mapTimeoutTimer);
        const ok = startButtonCapture((binding) => {
          clearTimeout(this.mapPromptTimer);
          clearTimeout(this.mapTimeoutTimer);
          this.cal ??= {};
          this.cal[ch] = binding;
          localStorage.setItem(CAL_KEY, JSON.stringify(this.cal));
          refresh();
          msg(`${name} → "${binding.id.replace("WebHID ", "").slice(0, 22)}" report ${binding.reportId}, byte ${binding.byte}, bit ${binding.bit}`);
          // A mapped wheel shifter defaults the profile to MANUAL (§6).
          if (this.gearAuto) this.setGearMode(false, `${name.toLowerCase()} mapped — gearbox now MANUAL (G toggles auto)`);
        });
        if (!ok) {
          msg("no raw-HID devices — click 'add device via raw HID' first, then map");
          return;
        }
        msg("HOLD EVERYTHING STILL…");
        this.mapPromptTimer = setTimeout(() => msg(`${name}: press it now!`), 750);
        this.mapTimeoutTimer = setTimeout(() => {
          if (cancelButtonCapture()) {
            msg(`${name}: no button press seen — check the device's report count climbs in the line above, then retry`);
          }
        }, 6000);
      });
    };
    wire("mapShiftUp", "shiftUp", "MAP UPSHIFT");
    wire("mapShiftDown", "shiftDown", "MAP DOWNSHIFT");
  }

  /** Register a function returning gamepad-shaped objects — WebHID-backed
   *  devices that Chrome's Gamepad API hides (once WebHID-opened) or simply
   *  never delivers data for (known with some Fanatec bases/pedals). */
  setVirtualPads(fn) {
    this.virtualPadsFn = fn;
  }

  /** All connected input devices: native gamepads + WebHID virtual pads. */
  gamepads() {
    const pads = [...(navigator.getGamepads?.() ?? [])].filter((g) => g && g.connected);
    for (const v of this.virtualPadsFn?.() ?? []) if (v?.connected) pads.push(v);
    return pads;
  }

  padById(id, pads = this.gamepads()) {
    return pads.find((g) => g.id === id) ?? null;
  }

  /** Begin per-channel detection across ALL devices. Two phases:
   *  0-700 ms  "hold still" — axes that move on their own get blacklisted
   *            (some devices report rolling counters/noise as axes, which
   *            would otherwise win every detection race);
   *  Pedals detect maximum travel automatically. The driver confirms
   *  each steering stop separately so neither sweep has a time limit. */
  startCalibration(channel, onDone) {
    const pads = this.gamepads();
    if (!pads.length) return false;
    this.calibrating = {
      channel,
      phase: channel === "steer" ? "left" : "pedal",
      baselines: new Map(pads.map((g) => [g.index, [...g.axes]])),
      noisy: new Set(),
      best: null,
      bestDev: 0,
      ticks: 0,
      padsAtStart: pads.map((g) => `${g.id.slice(0, 30)}(${g.axes.length}ax)`),
      t0: performance.now(),
    };
    this.onCalDone = onDone;
    return true;
  }

  /** Call every frame while a wizard is active. */
  tickCalibration() {
    const c = this.calibrating;
    if (!c) return;
    c.ticks++;
    const elapsed = performance.now() - c.t0;
    if (c.phase === "right") {
      const { id, axis, rest, ext } = c.best;
      const v = this.padById(id)?.axes[axis];
      // Only the same device and axis on the OTHER side can complete this.
      if (Number.isFinite(v) && (v - rest) * (ext - rest) < 0 &&
          Math.abs(v - rest) > Math.abs((c.best.right ?? rest) - rest)) c.best.right = v;
      return;
    }
    for (const gp of this.gamepads()) {
      let base = c.baselines.get(gp.index);
      if (!base) {
        c.baselines.set(gp.index, [...gp.axes]); // hot-plugged mid-calibration
        continue;
      }
      gp.axes.forEach((v, i) => {
        if (!Number.isFinite(v) || !Number.isFinite(base[i])) return;
        const dev = Math.abs(v - base[i]);
        const key = `${gp.index}:${i}`;
        if (elapsed < 700) {
          if (dev > 0.15) c.noisy.add(key); // self-moving axis: counter/noise
          return;
        }
        if (c.noisy.has(key)) return;
        if (dev > c.bestDev) {
          c.bestDev = dev;
          c.best = { id: gp.id, axis: i, rest: base[i], ext: v };
        }
      });
    }
    if (c.phase === "pedal" && elapsed > 3200) {
      // Snapshot for remote diagnostics (sent via the panel's diag button).
      this.lastCalDebug = {
        channel: c.channel,
        ticks: c.ticks,
        elapsedMs: Math.round(elapsed),
        bestDev: +c.bestDev.toFixed(3),
        best: c.best ? { id: c.best.id, axis: c.best.axis } : null,
        noisy: [...c.noisy],
        padsAtStart: c.padsAtStart,
      };
      if (c.best && c.bestDev > 0.15) {
        this.cal ??= {};
        this.cal[c.channel] = c.best;
        localStorage.setItem(CAL_KEY, JSON.stringify(this.cal));
        const short = c.best.id.split("(")[0].trim().slice(0, 28);
        this.onCalDone?.(
          `${c.channel} → "${short}" axis ${c.best.axis}` +
            (c.noisy.size ? ` (ignored ${c.noisy.size} self-moving axes)` : ""),
        );
      } else {
        // Name the best candidate even when it missed the bar — this makes
        // "nothing happened" failures diagnosable at a glance.
        const seen = c.best
          ? `largest movement: "${c.best.id.replace("WebHID ", "").split("(")[0].trim().slice(0, 22)}" axis ${c.best.axis} moved ${c.bestDev.toFixed(2)} (needs > 0.15)`
          : "zero movement on every axis of every device";
        this.onCalDone?.(`${c.channel}: not bound — ${seen}; ${c.noisy.size} noisy axes ignored`);
      }
      this.calibrating = null;
    }
  }

  confirmSteeringStop() {
    const c = this.calibrating;
    if (c?.channel !== "steer") return;
    this.tickCalibration();
    const b = c.best;
    if (!b || c.bestDev <= 0.15) return "Turn fully left before saving the left stop.";
    if (!Number.isFinite(this.padById(b.id)?.axes[b.axis])) return "Wheel disconnected. Reconnect it and retry.";
    if (c.phase === "left") {
      c.phase = "right";
      return "Turn fully right, then save the right stop.";
    }
    if (!(Math.abs(b.right - b.rest) > 0.15)) return "Turn fully right before saving the right stop.";
    this.cal ??= {};
    this.cal.steer = b;
    localStorage.setItem(CAL_KEY, JSON.stringify(this.cal));
    this.calibrating = null;
    this.onCalDone?.("Both stops saved. Center the wheel and check the steering meter.");
  }

  /** Human-readable current bindings for the setup panel. */
  bindingSummary() {
    if (!this.cal) return "no bindings yet";
    return Object.entries(this.cal)
      .map(([ch, c]) => {
        const dev = c.id.replace("WebHID ", "").split("(")[0].trim().slice(0, 18);
        // Axis channel vs shifter-button binding (reportId/byte/bit).
        return `${ch}: ${dev} ${c.axis !== undefined ? `ax${c.axis}` : `r${c.reportId} b${c.byte}.${c.bit}`}`;
      })
      .join(" · ");
  }

  /** Read one calibrated channel from its own device. null = unbound/missing. */
  readChannel(ch, signed, pads) {
    const c = this.cal?.[ch];
    if (!c) return null;
    const gp = this.padById(c.id, pads);
    if (!gp) return null;
    const v = gp.axes[c.axis];
    if (!Number.isFinite(v) || !Number.isFinite(c.rest) || !Number.isFinite(c.ext)) return null;
    const delta = v - c.rest;
    let span = c.ext - c.rest;
    // +1 is left, regardless of the hardware's polarity. A legacy one-stop
    // calibration retains its original mirrored range until detected again.
    if (signed && delta * span < 0 && Number.isFinite(c.right)) {
      const right = c.right - c.rest;
      if (right * span >= 0) return null;
      span = -right;
    }
    if (Math.abs(span) < 1e-3) return null;
    const n = delta / span;
    const s = this.steerSettings;
    if (signed) {
      const magnitude = (Math.abs(n) - s.deadZone) / (1 - s.deadZone);
      return magnitude > 0 ? Math.sign(n) * Math.min(1, magnitude) : 0;
    }
    // Preserve a linear load-cell response between the two pressure points.
    const value = ch === "brake" ? (n - s.brakeStart) / (s.brakeEnd - s.brakeStart) : n;
    return Math.max(0, Math.min(1, value));
  }

  /** A 1 g turn requires about wheelbase * g / speed² radians of steering,
   *  plus the difference between front and rear tire slip. Normalize by 30°
   *  lock. The denominator softens the transition to full lock at low speed. */
  speedSteerCap(speedMps) {
    if (!this.kbAssist.enabled || !this.kbAssist.speedSteer) return 1;
    return Math.min(1, 0.15 + 51 / (speedMps * speedMps + 18));
  }

  /** Read-only snapshot of live vehicle speed & wheel slip directly from either
   *  the caller's SimStateV1 or wasm linear memory (never flips Sim._stateBufs). */
  readLiveTelemetry(simState = null) {
    if (simState?.wheels?.length === 4) {
      const [a, b, c, d] = simState.wheels;
      return {
        speed: finite(simState.speed),
        steerAngle: 0.5 * (finite(a.steer) + finite(b.steer)),
        frontSlip: 0.5 * (finite(a.slipAngle) + finite(b.slipAngle)),
        rearSlip: 0.5 * (finite(c.slipAngle) + finite(d.slipAngle)),
        rearLon: Math.max(finite(c.slipRatio), finite(d.slipRatio)),
        frontMinLon: Math.min(finite(a.slipRatio), finite(b.slipRatio)),
      };
    }
    const e = this.sim()?.e;
    if (!e?.memory || !e?.sim_state_ptr) {
      return { speed: finite(simState?.speed), steerAngle: 0, frontSlip: 0, rearSlip: 0, rearLon: 0, frontMinLon: 0 };
    }
    const dv = new DataView(e.memory.buffer, e.sim_state_ptr(), 200);
    const read = offset => finite(dv.getFloat32(offset, true));
    const wheel = (i, offset) => read(56 + i * 32 + offset);
    return {
      speed: read(184),
      steerAngle: 0.5 * (wheel(0, 16) + wheel(1, 16)),
      frontSlip: 0.5 * (wheel(0, 28) + wheel(1, 28)),
      rearSlip: 0.5 * (wheel(2, 28) + wheel(3, 28)),
      rearLon: Math.max(wheel(2, 24), wheel(3, 24)),
      frontMinLon: Math.min(wheel(0, 24), wheel(1, 24)),
    };
  }

  /** Shape digital keyboard steering/throttle/brake BEFORE quantize() so
   *  replays stay 100% canonical while preventing abrupt tire snap-slip.
   *  Kernel convention (+Y yaw): +1 = full LEFT, -1 = full RIGHT. */
  sampleKeyboard(dtSec, simState = null) {
    const leftHeld = this.keys.has("ArrowLeft") || this.keys.has("KeyA");
    const rightHeld = this.keys.has("ArrowRight") || this.keys.has("KeyD");
    const thHeld = this.keys.has("ArrowUp") || this.keys.has("KeyW");
    const brHeld = this.keys.has("ArrowDown") || this.keys.has("KeyS");
    const hbHeld = this.keys.has("Space");

    const tel = this.readLiveTelemetry(simState);
    const { enabled, stability, traction, abs, response } = this.kbAssist;
    const fine = this.keys.has("ShiftLeft") || this.keys.has("ShiftRight");
    this.kFine = fine;
    const travel = fine ? 0.5 : 1;
    const dir = Number(leftHeld) - Number(rightHeld);
    // Slew in fractions of the *available* steering range. Short taps then
    // stay precise even at high speed, while a sustained press reaches lock.
    // Cross center quickly but never carry that rate into the opposite turn.
    if (dir * this.kSteer < 0) {
      this.kSteer = moveToward(this.kSteer, 0, 9 * dtSec);
    } else {
      const rate = !dir ? 5 : 2.9 * response * (fine ? 0.55 : 1);
      this.kSteer = moveToward(this.kSteer, dir * travel, rate * dtSec);
    }
    const u = this.kSteer;
    let steer = u * (0.42 + 0.58 * Math.abs(u)) * this.speedSteerCap(tel.speed);
    if (enabled && stability && tel.speed > 5 && !hbHeld) {
      // The kernel exports signed radians. Positive rear slip corresponds to
      // the tail moving right, requiring right (negative) countersteer.
      const counter = -Math.sign(tel.rearSlip) * Math.min(0.65, Math.max(0, Math.abs(tel.rearSlip) - 0.063) * 2.55);
      this.kCounterEnv += (counter - this.kCounterEnv) * Math.min(1, 38 * dtSec);
      const trim = Math.max(0, Math.abs(tel.frontSlip) - 0.123) * 2.8;
      this.kFrontTrim += (trim - this.kFrontTrim) * Math.min(1, 25 * dtSec);
      if (steer * tel.frontSlip > 0) steer -= Math.sign(steer) * Math.min(Math.abs(steer) * 0.65, this.kFrontTrim);

      // In the bicycle model, delta - alphaFront + alphaRear = wheelbase / radius.
      // Unwind early when rotation rises too quickly for the available grip.
      const bend = tel.steerAngle - tel.frontSlip + tel.rearSlip;
      const limit = 2.6 * 9.8 / (tel.speed * tel.speed);
      const yawTrim = Math.sign(bend) * Math.max(0, Math.abs(bend) - limit) * 5;
      this.kYawTrim += (yawTrim - this.kYawTrim) * Math.min(1, 55 * dtSec);
      if (steer * this.kYawTrim > 0) steer -= bounded(this.kYawTrim, Math.abs(steer));
      steer = bounded(steer + this.kCounterEnv, 1);
    } else {
      this.kCounterEnv = this.kFrontTrim = this.kYawTrim = 0;
    }

    // Brake wins a key overlap. Integrate the pedal at the requested rate
    // until measured wheel slip calls for a hold or release. This avoids the
    // old fixed ABS floor, which could keep wet tires locked indefinitely.
    const wet = this.sim()?.wet;
    const gas = thHeld && !brHeld;
    const gasTarget = gas ? travel : 0;
    const brakeTarget = brHeld ? travel : 0;
    // Below 4% slip, let the pedals take up normally. Each axis uses the
    // tire closest to losing grip on its axle. Keep separate unassisted
    // demands for the HUD so normal pedal travel never lights TC or ABS.
    const rear = Math.max(0, tel.rearLon - 0.04);
    const front = Math.max(0, -tel.frontMinLon - 0.04);
    let gasStep = 3.6 * dtSec;
    if (enabled && traction && gas && !hbHeld) {
      const error = (wet ? 0.08 : 0.115) - tel.rearLon;
      gasStep = Math.min(gasStep, error * 45 * dtSec - 2 * (rear - this.kPriorRear));
      if (tel.speed > 5) gasStep = Math.min(gasStep, (0.095 - Math.abs(tel.rearSlip)) * 75 * dtSec);
    }
    this.kPriorRear = rear;
    this.kThrottleDemand = pedalStep(this.kThrottleDemand, gasTarget, 3.6, 12, dtSec);
    const nextGas = pedalStep(this.kThrottle, gasTarget, 3.6, 12, dtSec);
    this.kThrottle = limitPedal(this.kThrottle, nextGas, gasStep, 12, dtSec);
    this.kTcEnv = gas && this.kThrottleDemand ? this.kThrottle / this.kThrottleDemand : 1;

    let brakeStep = 6 * dtSec;
    if (enabled && abs && brHeld && tel.speed > 2.5) {
      const error = (wet ? 0.075 : 0.10) + tel.frontMinLon;
      brakeStep = Math.min(brakeStep, error * 100 * dtSec - 1.2 * (front - this.kPriorFront));
    }
    this.kPriorFront = front;
    this.kBrakeDemand = pedalStep(this.kBrakeDemand, brakeTarget, 6, 14, dtSec);
    const nextBrake = pedalStep(this.kBrake, brakeTarget, 6, 14, dtSec);
    this.kBrake = limitPedal(this.kBrake, nextBrake, brakeStep, 16, dtSec);
    this.kAbsEnv = brHeld && this.kBrakeDemand ? this.kBrake / this.kBrakeDemand : 1;

    return { steer, throttle: this.kThrottle, brake: this.kBrake, handbrake: hbHeld };
  }

  /** Latest sample as floats: steer -1..1 (+1 = LEFT, -1 = RIGHT), throttle/brake
   *  0..1, plus the momentary shift buttons (quantize() packs them into flags). */
  sample(dtSec = 1 / 60, simState = null, tickEndMs = Infinity) {
    while (this.pendingKeys?.length && this.pendingKeys[0].at <= tickEndMs) {
      const {code, down} = this.pendingKeys.shift();
      if (down) this.keys.add(code);
      else this.keys.delete(code);
    }
    // One navigator.getGamepads() snapshot per tick — threaded through helpers.
    // A single NaN dtSec would poison the slew accumulators permanently.
    if (!Number.isFinite(dtSec) || dtSec < 0) dtSec = 1 / 60;
    if (!Number.isFinite(this.kSteer)) this.kSteer = 0;
    if (!Number.isFinite(this.kThrottle)) this.kThrottle = 0;
    if (!Number.isFinite(this.kBrake)) this.kBrake = 0;
    const keyboardOnly = this.kbAssist?.keyboardOnly;
    const pads = keyboardOnly ? [] : this.gamepads();
    this.kFine = false;
    const s = this.steerSettings;
    const shape = (v, scale = s.sensitivity) => Math.max(-1, Math.min(1, v * scale * (s.invert ? -1 : 1)));
    // Shift bits are path-independent: manual buttons OR the auto-shifter's
    // pulses (manual presses still work in auto — the kernel arbitrates).
    const shiftBits = this.readShiftBits(pads) | this.autoShiftBits(dtSec);
    const shiftUp = (shiftBits & FLAG_SHIFT_UP) !== 0;
    const shiftDown = (shiftBits & FLAG_SHIFT_DOWN) !== 0;
    // Calibrated multi-device rig takes precedence — any bound AXIS channel
    // activates it (unbound channels read 0 / fall back to keys; a lone
    // shifter binding must not hijack a standard pad's axes).
    if (!keyboardOnly && this.cal && CHANNELS.some((ch) => this.cal[ch])) {
      const boundIds = new Set(CHANNELS.map((ch) => this.cal?.[ch]?.id).filter(Boolean));
      const present = [...boundIds].filter((id) => this.padById(id, pads)).length;
      const rawSteer = this.readChannel("steer", true, pads);
      const rawThrottle = this.readChannel("throttle", false, pads);
      const rawBrake = this.readChannel("brake", false, pads);
      const kb = (rawSteer === null || rawThrottle === null || rawBrake === null)
        ? this.sampleKeyboard(dtSec, simState)
        : null;
      return {
        // Match rim degrees on high-rotation bases. Shorter ranges scale
        // to full car lock, so tight turns remain accessible.
        steer: rawSteer !== null
          ? shape(rawSteer, s.range ? Math.max(1, s.range / (2 * RIM_LOCK_DEG)) : s.sensitivity)
          : kb.steer,
        throttle: rawThrottle !== null ? rawThrottle : kb.throttle,
        brake: rawBrake !== null ? rawBrake : kb.brake,
        handbrake: (this.readChannel("handbrake", false, pads) ?? 0) > 0.5 || this.keys.has("Space"),
        shiftUp,
        shiftDown,
        device: `rig: ${present}/${boundIds.size} bound device(s) present`,
      };
    }
    // Zero-config controllers: prefer a standard-mapped pad among ALL devices.
    // W3C Gamepad axes[0] reports left = -1, right = +1 → negate for kernel (+1 = LEFT).
    const std = pads.find((g) => g.mapping === "standard");
    if (std) {
      const dz = (v) => (Math.abs(v) < 0.08 ? 0 : (v - Math.sign(v) * 0.08) / 0.92);
      const rawPad = -dz(std.axes[0] ?? 0);
      const curved = Math.sign(rawPad) * (0.72 * Math.abs(rawPad) + 0.28 * rawPad * rawPad);
      return {
        steer: shape(curved),
        throttle: std.buttons[7]?.value ?? 0,
        brake: std.buttons[6]?.value ?? 0,
        handbrake: std.buttons[0]?.pressed ?? false,
        shiftUp,
        shiftDown,
        device: `${std.id.slice(0, 40)} (standard mapping) — A = handbrake, LB/RB = shift`,
      };
    }
    // Keyboard: speed-sensitive progressive steering + optional TC/ABS/stability.
    const kb = this.sampleKeyboard(dtSec, simState);
    return {
      steer: kb.steer,
      throttle: kb.throttle,
      brake: kb.brake,
      handbrake: kb.handbrake,
      shiftUp,
      shiftDown,
      device: pads.length ? `keyboard (${pads.length} device(s) seen — press I to bind)` : "keyboard",
    };
  }

  setSteerSettings(patch) {
    this.steerSettings = { ...this.steerSettings, ...patch };
    localStorage.setItem(STEER_KEY, JSON.stringify(this.steerSettings));
  }

  setKbAssist(patch) {
    const next = keyboardOptions({ ...this.kbAssist, ...patch });
    if (next.keyboardOnly !== this.kbAssist.keyboardOnly) this.releaseControls();
    this.kbAssist = next;
    localStorage.setItem(KB_ASSIST_KEY, JSON.stringify(this.kbAssist));
  }

  clearCalibration() {
    this.calibrating = null;
    this.cal = null; // includes shiftUp/shiftDown button bindings
    localStorage.removeItem(CAL_KEY);
    this.refreshShiftUI?.();
  }
}

/** Quantize per CONTRACTS §2 — these integers are the canonical truth.
 *  flags: bit 0 = handbrake, bit 1 = shift up, bit 2 = shift down (held
 *  state; the kernel edge-detects, DRIVETRAIN §1). */
export function quantize(raw, out = {}) {
  out.steer = Math.max(-32767, Math.min(32767, Math.round(raw.steer * 32767)));
  out.throttle = Math.max(0, Math.min(65535, Math.round(raw.throttle * 65535)));
  out.brake = Math.max(0, Math.min(65535, Math.round(raw.brake * 65535)));
  out.flags = (raw.handbrake ? FLAG_HANDBRAKE : 0) | (raw.shiftUp ? FLAG_SHIFT_UP : 0) |
    (raw.shiftDown ? FLAG_SHIFT_DOWN : 0);
  return out;
}
