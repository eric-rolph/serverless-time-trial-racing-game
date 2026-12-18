import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Input, quantize, sanitizeSteerSettings } from "../public/js/input.js";
import { touchControls } from "../public/js/session.js";

let db;
let pads;
let nowMs;

beforeEach(() => {
  db = new Map();
  pads = [];
  nowMs = 1000;
  vi.stubGlobal("localStorage", {
    getItem: (k) => (db.has(k) ? db.get(k) : null),
    setItem: (k, v) => db.set(k, String(v)),
    removeItem: (k) => db.delete(k),
  });
  vi.stubGlobal("addEventListener", vi.fn());
  vi.stubGlobal("navigator", { getGamepads: () => pads });
  vi.spyOn(performance, "now").mockImplementation(() => nowMs);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("quantize non-finite input guards", () => {
  it("clamps NaN, ±Infinity, and undefined axes safely to zero while preserving flags", () => {
    expect(quantize({ steer: NaN, throttle: NaN, brake: NaN })).toEqual({
      steer: 0,
      throttle: 0,
      brake: 0,
      flags: 0,
    });
    expect(quantize({ steer: Infinity, throttle: -Infinity, brake: undefined })).toEqual({
      steer: 0,
      throttle: 0,
      brake: 0,
      flags: 0,
    });
    expect(
      quantize({
        steer: -Infinity,
        throttle: Infinity,
        brake: NaN,
        handbrake: true,
        shiftUp: true,
        shiftDown: true,
      }),
    ).toEqual({
      steer: 0,
      throttle: 0,
      brake: 0,
      flags: 7,
    });
    expect(quantize({ steer: 2.5, throttle: -0.2, brake: 1.8 })).toEqual({
      steer: 32767,
      throttle: 0,
      brake: 65535,
      flags: 0,
    });
  });
});

describe("Input.sample() with NaN gamepad axes and triggers", () => {
  it("returns all-finite outputs when standard gamepad axes/triggers/timestamp are NaN or ±Infinity", () => {
    pads.push({
      id: "BrokenPad",
      index: 0,
      connected: true,
      mapping: "standard",
      timestamp: NaN,
      axes: [NaN, Infinity, -Infinity, NaN],
      buttons: Array.from({ length: 8 }, (_, i) => ({
        pressed: false,
        value: i === 6 ? NaN : i === 7 ? Infinity : 0,
      })),
    });

    const input = new Input();
    const raw = input.sample(1 / 400);
    expect(raw.source).toBe("gamepad");
    expect(Number.isFinite(raw.steer)).toBe(true);
    expect(Number.isFinite(raw.throttle)).toBe(true);
    expect(Number.isFinite(raw.brake)).toBe(true);
    expect(Number.isFinite(raw.padTs)).toBe(true);
    expect(raw.steer + 0).toBe(0);
    expect(raw.throttle).toBe(0);
    expect(raw.brake).toBe(0);
    expect(raw.padTs).toBe(0);
    const q = quantize(raw);
    expect(q.steer + 0).toBe(0);
    expect(q.throttle).toBe(0);
    expect(q.brake).toBe(0);
    expect(q.flags).toBe(0);
  });

  it("handles NaN/Infinity axes on a calibrated multi-device rig without poisoning output", () => {
    pads.push({
      id: "DDWheel",
      index: 0,
      connected: true,
      mapping: "",
      timestamp: NaN,
      axes: [NaN, Infinity, -Infinity],
      buttons: [],
    });

    const input = new Input();
    input.cal = {
      steer: { id: "DDWheel", axis: 0, rest: 0, ext: -1 },
      throttle: { id: "DDWheel", axis: 1, rest: -1, ext: 1 },
      brake: { id: "DDWheel", axis: 2, rest: -1, ext: 1 },
    };
    const raw = input.sample(1 / 400);
    expect(Number.isFinite(raw.steer)).toBe(true);
    expect(Number.isFinite(raw.throttle)).toBe(true);
    expect(Number.isFinite(raw.brake)).toBe(true);
    expect(raw.padTs).toBe(0);
    const q = quantize(raw);
    expect(q.steer + 0).toBe(0);
    expect(q.throttle).toBe(0);
    expect(q.brake).toBe(0);
    expect(q.flags).toBe(0);
  });
});

describe("setSteerSettings hostile parameter sanitization", () => {
  it("rejects NaN, deadZone=1, and brakeStart === brakeEnd without dividing by zero", () => {
    const input = new Input();
    input.setSteerSettings({
      sensitivity: NaN,
      range: NaN,
      deadZone: 1,
      brakeStart: 0.2,
      brakeEnd: 0.2,
    });
    expect(input.steerSettings.sensitivity).toBe(1);
    expect(input.steerSettings.range).toBe(0);
    expect(input.steerSettings.deadZone).toBe(0);
    expect(input.steerSettings.brakeStart).toBe(0.2);
    expect(input.steerSettings.brakeEnd).toBe(1);
    expect(input.steerSettings.brakeEnd).toBeGreaterThan(input.steerSettings.brakeStart);

    // Direct sanitizeSteerSettings check when base already has a close brakeStart/brakeEnd
    const sanitized = sanitizeSteerSettings(
      { deadZone: 1, brakeStart: 0.2, brakeEnd: 0.2, sensitivity: Infinity, range: -50 },
      { sign2: true, invert: false, sensitivity: 1.2, range: 540, deadZone: 0.03, brakeStart: 0.1, brakeEnd: 0.8 },
    );
    expect(sanitized.deadZone).toBe(0.03);
    expect(sanitized.sensitivity).toBe(1.2);
    expect(sanitized.range).toBe(540);
    expect(sanitized.brakeStart).toBe(0.2);
    expect(sanitized.brakeEnd).toBe(0.8);

    // Verify reading calibrated brake & steer stays finite
    pads.push({ id: "Rig", index: 0, connected: true, axes: [0.5, 0.5], buttons: [] });
    input.cal = {
      steer: { id: "Rig", axis: 0, rest: 0, ext: 1 },
      brake: { id: "Rig", axis: 1, rest: 0, ext: 1 },
    };
    const sample = input.sample(1 / 400);
    expect(Number.isFinite(sample.steer)).toBe(true);
    expect(Number.isFinite(sample.brake)).toBe(true);
  });
});

describe("CAL_KEY corruption & throwing localStorage resilience", () => {
  it.each(["123", "[]", "{", JSON.stringify({ steer: { axis: 0 } })])(
    "ignores corrupted CAL_KEY=%j and leaves cal=null",
    (rawCal) => {
      db.set("sttr-input-cal-v2", rawCal);
      const input = new Input();
      expect(input.cal).toBeNull();
    },
  );

  it("never throws when localStorage throws QuotaExceededError on getItem/setItem/removeItem", () => {
    const quota = Object.assign(new Error("QuotaExceededError"), { name: "QuotaExceededError" });
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw quota;
      },
      setItem: () => {
        throw quota;
      },
      removeItem: () => {
        throw quota;
      },
    });

    const input = new Input();
    expect(input.cal).toBeNull();
    expect(() => input.setSteerSettings({ deadZone: 0.04 })).not.toThrow();
    expect(() => input.setKbAssist({ response: 0.8 })).not.toThrow();
    expect(() => input.setGearMode(false)).not.toThrow();
    expect(() => input.clearCalibration()).not.toThrow();
    expect(input.steerSettings.deadZone).toBe(0.04);
    expect(input.kbAssist.response).toBe(0.8);
    expect(input.gearAuto).toBe(false);
  });
});

describe("queueKey timestamps, standard gamepad deadZone override, and touchControls", () => {
  it("clamps negative, NaN, and far-future event timeStamps to performance.now()", () => {
    const input = new Input();
    const events = [];
    input.onBehaviorKey = (code, down, trusted, at) => events.push({ code, down, trusted, at });

    nowMs = 2500;
    input.queueKey({ code: "KeyW", timeStamp: -50, isTrusted: true }, true);
    input.queueKey({ code: "KeyW", timeStamp: NaN, isTrusted: true }, false);
    input.queueKey({ code: "KeyA", timeStamp: 99_999, isTrusted: false }, true);

    expect(input.pendingKeys.map((k) => k.at)).toEqual([2500, 2500, 2500]);
    expect(events).toEqual([
      { code: "KeyW", down: true, trusted: true, at: 2500 },
      { code: "KeyW", down: false, trusted: true, at: 2500 },
      { code: "KeyA", down: true, trusted: false, at: 2500 },
    ]);
  });

  it("honors steerSettings.deadZone override on standard-mapped gamepads", () => {
    const pad = {
      id: "Xbox Controller",
      index: 0,
      connected: true,
      mapping: "standard",
      timestamp: 500,
      axes: [-0.05, 0, 0, 0],
      buttons: Array.from({ length: 8 }, () => ({ pressed: false, value: 0 })),
    };
    pads.push(pad);

    const input = new Input();
    // Default deadZone=0 -> standard gamepad falls back to 0.08, so -0.05 is centered (0)
    expect(input.sample(1 / 400).steer + 0).toBe(0);

    // Tightening deadZone to 0.02 exposes the -0.05 deflection (+steer = left)
    input.setSteerSettings({ deadZone: 0.02 });
    expect(input.sample(1 / 400).steer).toBeGreaterThan(0);

    // Widening deadZone to 0.10 suppresses -0.09 back to 0
    input.setSteerSettings({ deadZone: 0.1 });
    pad.axes[0] = -0.09;
    expect(input.sample(1 / 400).steer + 0).toBe(0);
  });

  it("fires onBehaviorKey from touchControls on pointerdown and final lostpointercapture", () => {
    const makeButton = (key) => {
      const target = new EventTarget();
      target.dataset = { key };
      target.setPointerCapture = vi.fn();
      return target;
    };
    const btnGas = makeButton("KeyW");
    const classList = { toggle: vi.fn() };
    vi.stubGlobal("document", {
      body: { classList },
      getElementById: () => null,
      querySelectorAll: (sel) => (sel === "#touch button" ? [btnGas] : []),
    });

    const input = new Input();
    const calls = [];
    input.onBehaviorKey = (code, down, trusted, at) => calls.push({ code, down, trusted, at });

    touchControls(input);

    // First finger presses gas -> fires keydown
    const down1 = Object.assign(new Event("pointerdown"), { pointerId: 1 });
    Object.defineProperty(down1, "timeStamp", { value: 1234 });
    btnGas.dispatchEvent(down1);
    expect(input.keys.has("KeyW")).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ code: "KeyW", down: true, at: 1234 });

    // Second finger on same button -> already held, does NOT duplicate keydown
    const down2 = Object.assign(new Event("pointerdown"), { pointerId: 2 });
    btnGas.dispatchEvent(down2);
    expect(calls).toHaveLength(1);

    // First finger lifts -> still held by pointer 2
    btnGas.dispatchEvent(Object.assign(new Event("lostpointercapture"), { pointerId: 1 }));
    expect(input.keys.has("KeyW")).toBe(true);
    expect(calls).toHaveLength(1);

    // Second finger lifts -> released and fires keyup
    nowMs = 1500;
    const up2 = Object.assign(new Event("lostpointercapture"), { pointerId: 2 });
    Object.defineProperty(up2, "timeStamp", { value: 1500 });
    btnGas.dispatchEvent(up2);
    expect(input.keys.has("KeyW")).toBe(false);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual({ code: "KeyW", down: false, trusted: false, at: 1500 });
  });

  it("releases cleanly via pointerup/pointercancel when setPointerCapture throws, is idempotent, and propagates isTrusted + bounded timeStamp", () => {
    const makeMockButton = (key) => {
      const listeners = new Map();
      return {
        dataset: { key },
        setPointerCapture: vi.fn(() => {
          throw new Error("pointer capture unsupported");
        }),
        addEventListener: (type, fn) => {
          if (!listeners.has(type)) listeners.set(type, []);
          listeners.get(type).push(fn);
        },
        emit: (type, ev) => {
          for (const fn of listeners.get(type) ?? []) fn(ev);
        },
      };
    };

    const btnGas = makeMockButton("KeyW");
    const classList = { toggle: vi.fn() };
    vi.stubGlobal("document", {
      body: { classList },
      getElementById: () => null,
      querySelectorAll: (sel) => (sel === "#touch button" ? [btnGas] : []),
    });

    const input = new Input();
    const calls = [];
    input.onBehaviorKey = (code, down, trusted, at) => calls.push({ code, down, trusted, at });

    touchControls(input);

    // 1. Trusted press + pointerup release even though setPointerCapture throws
    nowMs = 2000;
    btnGas.emit("pointerdown", { pointerId: 10, isTrusted: true, timeStamp: 1980, preventDefault: vi.fn() });
    expect(btnGas.setPointerCapture).toHaveBeenCalledWith(10);
    expect(input.keys.has("KeyW")).toBe(true);
    expect(calls[0]).toEqual({ code: "KeyW", down: true, trusted: true, at: 1980 });

    nowMs = 2150;
    btnGas.emit("pointerup", { pointerId: 10, isTrusted: true, timeStamp: 2140 });
    expect(input.keys.has("KeyW")).toBe(false);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual({ code: "KeyW", down: false, trusted: true, at: 2140 });

    // Duplicate lostpointercapture / pointercancel after pointerup must be idempotent
    btnGas.emit("lostpointercapture", { pointerId: 10, isTrusted: true, timeStamp: 2150 });
    btnGas.emit("pointercancel", { pointerId: 10, isTrusted: true, timeStamp: 2150 });
    expect(calls).toHaveLength(2);

    // 2. Untrusted press + pointercancel release with out-of-bounds timeStamps clamped to performance.now()
    nowMs = 3000;
    btnGas.emit("pointerdown", { pointerId: 11, isTrusted: false, timeStamp: -50, preventDefault: vi.fn() });
    expect(input.keys.has("KeyW")).toBe(true);
    expect(calls[2]).toEqual({ code: "KeyW", down: true, trusted: false, at: 3000 });

    nowMs = 3250;
    btnGas.emit("pointercancel", { pointerId: 11, isTrusted: false, timeStamp: 999_999 });
    expect(input.keys.has("KeyW")).toBe(false);
    expect(calls).toHaveLength(4);
    expect(calls[3]).toEqual({ code: "KeyW", down: false, trusted: false, at: 3250 });
  });
});

describe("hid-input WebHID trust guards", () => {
  it("rejects plain duck-typed objects when globalThis.HIDDevice exists and ignores untrusted inputreport events", async () => {
    vi.resetModules();

    class FakeHIDDevice {
      constructor(productName) {
        this.productName = productName;
        this.opened = true;
        this.collections = [
          {
            inputReports: [
              {
                reportId: 1,
                items: [
                  {
                    reportSize: 16,
                    reportCount: 1,
                    usages: [0x00010030], // Generic Desktop X
                    logicalMinimum: 0,
                    logicalMaximum: 65535,
                  },
                ],
              },
            ],
          },
        ];
        this._listeners = new Map();
      }
      addEventListener(type, fn) {
        if (!this._listeners.has(type)) this._listeners.set(type, []);
        this._listeners.get(type).push(fn);
      }
      emit(type, ev) {
        for (const fn of this._listeners.get(type) ?? []) fn(ev);
      }
    }

    vi.stubGlobal("HIDDevice", FakeHIDDevice);
    const hid = await import("../public/js/hid-input.js");

    // Plain duck-typed object must be rejected when WebHID HIDDevice exists
    const fakePlain = {
      productName: "SpoofWheel",
      opened: true,
      collections: [],
      addEventListener: vi.fn(),
    };
    await expect(hid.registerHidDevice(fakePlain)).rejects.toThrow(TypeError);
    await expect(hid.registerHidDevice(fakePlain)).rejects.toThrow("expected HIDDevice");

    // Real HIDDevice instance succeeds
    const realDev = new FakeHIDDevice("Fanatec DD");
    const src = await hid.registerHidDevice(realDev);
    expect(src.reportsSeen).toBe(0);

    // Synthetic untrusted inputreport (isTrusted === false) must be ignored completely
    const untrustedPayload = new Uint8Array([0xff, 0xff]);
    realDev.emit("inputreport", {
      isTrusted: false,
      reportId: 1,
      timeStamp: 1100,
      data: new DataView(untrustedPayload.buffer),
    });
    expect(src.reportsSeen).toBe(0);
    expect(src.axes).toEqual([]);
    expect(hid.readReportBit({ id: "WebHID Fanatec DD", reportId: 1, byte: 0, bit: 0 })).toBe(false);

    // Trusted inputreport (isTrusted === true) is accepted and decoded
    const trustedPayload = new Uint8Array([0xff, 0xff]);
    realDev.emit("inputreport", {
      isTrusted: true,
      reportId: 1,
      timeStamp: 1200,
      data: new DataView(trustedPayload.buffer),
    });
    expect(src.reportsSeen).toBe(1);
    expect(src.lastReportTs).toBe(1200);
    expect(hid.hidVirtualPads()[0].axes[0]).toBeCloseTo(1, 5);
    expect(hid.readReportBit({ id: "WebHID Fanatec DD", reportId: 1, byte: 0, bit: 0 })).toBe(true);
  });
});

describe("standard gamepad speed-sensitive scaling, asymmetric slew, and counter-steer catch", () => {
  const makePad = (ax0 = 0) => ({
    id: "Xbox Wireless Controller",
    index: 0,
    connected: true,
    mapping: "standard",
    timestamp: 1000,
    axes: [ax0, 0, 0, 0],
    buttons: Array.from({ length: 8 }, () => ({ pressed: false, value: 0 })),
  });

  const makeState = (speed, rearSlip = 0) => ({
    speed,
    wheels: [
      { steer: 0, slipAngle: 0, slipRatio: 0, compression: 0.05 },
      { steer: 0, slipAngle: 0, slipRatio: 0, compression: 0.05 },
      { steer: 0, slipAngle: rearSlip, slipRatio: 0, compression: 0.05 },
      { steer: 0, slipAngle: rearSlip, slipRatio: 0, compression: 0.05 },
    ],
  });

  it("keeps padSpeedSteerScale monotonic above 30 m/s with an asymptotic 0.38 floor", () => {
    const input = new Input();
    expect(input.padSpeedSteerScale(NaN)).toBe(1);
    expect(input.padSpeedSteerScale(-10)).toBe(1);
    expect(input.padSpeedSteerScale(0)).toBe(1);
    expect(input.padSpeedSteerScale(30)).toBe(1);

    const speeds = [30, 35, 45, 55, 70, 90, 140, 300];
    let prev = Infinity;
    for (const v of speeds) {
      const s = input.padSpeedSteerScale(v);
      expect(s).toBeLessThanOrEqual(prev);
      if (v > 30) expect(s).toBeLessThan(prev);
      expect(s).toBeGreaterThan(0.38);
      prev = s;
    }
    expect(input.padSpeedSteerScale(1000)).toBeCloseTo(0.38, 2);
  });

  it("damps partial thumbstick deflection more strongly at high speed than low speed", () => {
    const pad = makePad(-0.5);
    pads.push(pad);

    const lowInput = new Input();
    const lowSteer = lowInput.sample(1 / 60, makeState(10)).steer;

    const hiInput = new Input();
    const hiSteer = hiInput.sample(1 / 60, makeState(70)).steer;

    expect(lowSteer).toBeGreaterThan(0.35);
    expect(hiSteer).toBeGreaterThan(0.05);
    expect(hiSteer).toBeLessThan(lowSteer * 0.5);

    // Passing simState = null explicitly (Setup calibration) returns full 100% raw travel
    pad.axes[0] = -1;
    expect(hiInput.sample(1 / 60, null).steer).toBeCloseTo(1, 5);
  });

  it("rate-limits turn-in more gently than unwinding back to center at speed", () => {
    const pad = makePad(0);
    pads.push(pad);
    const input = new Input();
    const st = makeState(55);
    const dt = 1 / 60;

    // Prime padSteerActive at center
    expect(input.sample(dt, st).steer).toBe(0);

    // Turning IN from 0 -> full left (axes[0] = -1): slews at slow turn-in rate
    pad.axes[0] = -1;
    const afterTurnIn = input.sample(dt, st).steer;
    const turnInRate = Math.abs(afterTurnIn) / dt;
    expect(turnInRate).toBeGreaterThan(3.5);
    expect(turnInRate).toBeLessThan(5.8);

    // Let steering settle at steady left deflection, then UNWIND back to center
    for (let i = 0; i < 60; i++) input.sample(dt, st);
    const settled = input.padSteer;
    expect(settled).toBeGreaterThan(0.5);

    pad.axes[0] = 0;
    const afterUnwind = input.sample(dt, st).steer;
    const unwindRate = Math.abs(settled - afterUnwind) / dt;
    expect(unwindRate).toBeGreaterThan(turnInRate * 1.8);
    expect(unwindRate).toBeGreaterThan(9.5);
  });

  it("boosts catch slew rate to 12.5/s and relaxes high-speed floor up to 0.62 when counter-steering opposing rearSlip", () => {
    const dt = 1 / 60;

    // Baseline at 75 m/s with zero rearSlip: turning right (axes[0] = +1 -> steer < 0)
    const padNormal = makePad(0);
    pads.push(padNormal);
    const normal = new Input();
    normal.sample(dt, makeState(75, 0)); // prime padSteerActive
    padNormal.axes[0] = 1;
    const normalStep = normal.sample(dt, makeState(75, 0)).steer;
    const normalRate = Math.abs(normalStep) / dt;
    for (let i = 0; i < 60; i++) normal.sample(dt, makeState(75, 0));
    const normalMax = Math.abs(normal.sample(dt, makeState(75, 0)).steer);

    // Active counter-steer at 75 m/s: tail sliding right (rearSlip = +0.18 > 0.055),
    // driver steers right (axes[0] = +1 -> rawPadSteer = -1, rawPadSteer * rearSlip < 0)
    const catchInp = new Input();
    padNormal.axes[0] = 0;
    catchInp.sample(dt, makeState(75, 0.18)); // prime padSteerActive at 0
    padNormal.axes[0] = 1;
    const catchStep = catchInp.sample(dt, makeState(75, 0.18)).steer;
    const catchRate = Math.abs(catchStep) / dt;
    expect(catchRate).toBeCloseTo(12.5, 1);
    expect(catchRate).toBeGreaterThan(normalRate * 2.5);

    for (let i = 0; i < 60; i++) catchInp.sample(dt, makeState(75, 0.18));
    const catchMax = Math.abs(catchInp.sample(dt, makeState(75, 0.18)).steer);
    expect(normalMax).toBeLessThan(0.55);
    expect(catchMax).toBeCloseTo(0.62, 2);
    expect(catchMax).toBeGreaterThan(normalMax + 0.08);
  });
});
