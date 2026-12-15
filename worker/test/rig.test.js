import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Input, quantize, RIM_LOCK_DEG } from "../public/js/input.js";
import { hidDiagnostics, hidVirtualPads, readReportBit, registerHidDevice } from "../public/js/hid-input.js";
import { TelemetryHUD, driverWheelIndices } from "../public/js/telemetry.js";

let pads, input, time;
beforeEach(() => {
  const db = new Map();
  vi.stubGlobal("localStorage", {
    setItem: (k,v) => db.set(k,v),
    getItem: k => db.get(k) ?? null,
    removeItem: k => db.delete(k),
  });
  pads = [
    {id:"rim", index:0, connected:true, axes:[.08,0]},
    {id:"pedals", index:1, connected:true, axes:[1,-1]},
  ];
  time = 0;
  vi.spyOn(performance, "now").mockImplementation(() => time);
  vi.stubGlobal("navigator", {getGamepads: () => pads});
  vi.stubGlobal("addEventListener", vi.fn());
  input = new Input();
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("separate wheel and pedal calibration", () => {
  it.each([1, -1])("measures two independent stops with axis direction %i", sign => {
    const complete = vi.fn();
    const wheel = pads[0].axes;
    input.startCalibration("steer", complete);
    time = 400;
    wheel[1] = .9; // noisy channel
    input.tickCalibration();
    time = 5500;
    wheel[0] = .08 - sign * .8;
    input.confirmSteeringStop();
    expect(input.calibrating.phase).toBe("right");
    pads[1].axes[0] = -1;
    input.confirmSteeringStop();
    expect(complete).not.toHaveBeenCalled();
    wheel[0] = .08 + sign * .64;
    input.confirmSteeringStop();
    expect(complete).toHaveBeenCalledOnce();
    const restored = new Input();
    expect(quantize(restored.sample()).steer).toBe(-32767);
    wheel[0] = .08 + sign * .32;
    expect(restored.sample().steer).toBeCloseTo(-.5);
    wheel[0] = .08;
    expect(restored.sample().steer).toBe(0);
    wheel[0] = .08 - sign * .8;
    expect(quantize(restored.sample()).steer).toBe(32767);
  });

  it("keeps legacy one-stop steering and isolates the physical range from keyboard sensitivity", () => {
    input.cal = {steer:{id:"rim",axis:0,rest:0,ext:-1}};
    pads[0].axes[0] = -.5;
    input.setSteerSettings({sensitivity:1.6});
    expect(input.sample().steer).toBeCloseTo(.8);
    input.setSteerSettings({range:900});
    expect(input.sample().steer * RIM_LOCK_DEG).toBeCloseTo(225);
    pads[0].axes[0] = 1;
    expect(input.sample().steer).toBe(-1);
    input.setSteerSettings({range:540,invert:true});
    expect(input.sample().steer).toBe(1);
    pads[0].axes[0] = .009;
    input.setSteerSettings({deadZone:.01});
    expect(input.sample().steer).toBeCloseTo(0);
  });

  it("maps reversed load-cell travel linearly between configured pressures and releases on disconnect", () => {
    input.startCalibration("brake", vi.fn());
    time = 3300;
    pads[1].axes[0] = -1;
    input.tickCalibration();
    input.setSteerSettings({brakeStart:.1,brakeEnd:.9});
    for (const [v, expected] of [[.91,0],[.4,.25],[0,.5],[-.8,1],[-1,1]]) {
      pads[1].axes[0] = v;
      expect(input.sample().brake).toBeCloseTo(expected);
    }
    pads[1].connected = false;
    expect(input.sample().brake).toBe(0);
    pads[1].connected = true;
    pads[1].axes[0] = NaN;
    expect(input.sample().brake).toBe(0);
  });

  it("keeps the existing center if detection is interrupted and resets corrupt options", () => {
    localStorage.setItem("sttr-steer-settings", "broken");
    expect(new Input().steerSettings.range).toBe(0);
    input.cal = {steer:{id:"rim",axis:0,rest:0,ext:-1}};
    input.startCalibration("steer", vi.fn());
    time = 1000;
    pads[0].axes[0] = -.7;
    input.confirmSteeringStop();
    pads[0].connected = false;
    expect(input.confirmSteeringStop()).toMatch(/disconnect/);
    expect(input.cal.steer.rest).toBe(0);
    expect(input.sample().steer).toBe(0);
  });

  it("keeps HID indices stable across delayed reports and ignores a stale paddle", async () => {
    let emit;
    const device = {
      opened:true, productName:"fixture",
      addEventListener: (_, cb) => { emit = cb; },
      open:async () => {device.opened = true;},
      collections:[{inputReports:[2,1].map(reportId=>({
        reportId,items:[{reportSize:8, reportCount:1, usages:[0x10030]}],
      }))}],
    };
    await registerHidDevice(device);
    const send = (reportId, value) => emit({ reportId, data:new DataView(Uint8Array.of(value).buffer) });
    send(2,255);
    expect(hidVirtualPads()[0].axes).toEqual([null,1]);
    expect(hidDiagnostics()).toContain("1.00");
    send(1,0);
    expect(hidVirtualPads()[0].axes).toEqual([-1,1]);
    const paddle = {id:"WebHID fixture",reportId:2,byte:0,bit:0};
    expect(readReportBit(paddle)).toBe(true);
    device.opened = false;
    expect(readReportBit(paddle)).toBe(false);
    await registerHidDevice(device);
    expect(readReportBit(paddle)).toBe(false);
    expect(hidVirtualPads()[0].axes).toEqual([]);
  });
});

it("records 20 Hz plus the exact finish without rendering or inventing a wheel command", () => {
  const hud = new TelemetryHUD();
  const state = {
    speed:25, linVel:[0,0,25], quat:[0,0,0,1], lapProgress:.1,
    wheels:Array.from({length:4}, (_,i) => ({pos:[i%2,0,0], slipRatio:-.999, compression:.039, slipAngle:i*.01})),
  };
  const sim = {rpm:()=>5600, gear:()=>3, tireTemp:i=>60+i, ffbTorque:()=>8.24};
  const q = {steer:32767, throttle:0, brake:65535};
  hud.resetLap(state);
  for(let i=1;i<=40;i++) hud.record(state,i,q,sim,null,false);
  expect(hud.lockup).toBe(true);
  state.speed = 1;
  hud.record(state,41,q,sim,{command:-.9,saturated:true},true);
  expect(hud.lockup).toBe(false);
  expect(hud.lapRows.map(r => r[0])).toEqual(["0.0500","0.1000","0.1025"]);
  expect(hud.lapRows[0].slice(11,19)).toEqual(["0.010","0.000","0.030","0.020",61,60,63,62]);
  expect(hud.lapRows[0].slice(19,22)).toEqual(["390.00","",""]);
  expect(hud.lapRows[2].slice(19,23)).toEqual(["390.00","-0.90000",1,"-0.9990"]);
  expect(hud.lapRows[2].slice(-4)).toEqual(Array(4).fill("39.00"));
});

it("labels actual wheel sides on the +X start straight even if ABI order changes", () => {
  const quat = [0,Math.SQRT1_2,0,Math.SQRT1_2];
  const wheels = [.84,-.84,.84,-.84].map(z => ({pos:[1.29,.32,z]}));
  expect(driverWheelIndices({quat,wheels})).toEqual([1,0,3,2]);
  expect(driverWheelIndices({quat,wheels:[wheels[1],wheels[0],wheels[3],wheels[2]]})).toEqual([0,1,2,3]);
});
