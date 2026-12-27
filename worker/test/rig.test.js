import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { CAR } from "../public/js/car-data.js";
import { Sim } from "../public/js/sim.js";
import { rimDeg } from "../public/js/onboard-motion.js";
import { Input, quantize, RIM_LOCK_DEG, wheelLockDeg } from "../public/js/input.js";
import { hidDiagnostics, hidVirtualPads, readReportBit, registerHidDevice } from "../public/js/hid-input.js";
import { RackTrace, TelemetryHUD, driverWheelIndices } from "../public/js/telemetry.js";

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

  it("uses the same central lock and ratio as the physics rack, including both exports", () => {
    const source = readFileSync(new URL("../../physics/src/vehicle.c", import.meta.url), "utf8");
    const max = Number(source.match(/\.max_steer\s*=\s*([\d.]+)f/)[1]) * 180 / Math.PI;
    const ratio = Number(source.match(/\.ffb_steering_ratio\s*=\s*([\d.]+)f/)[1]);
    expect(CAR.steeringLockDeg).toBeCloseTo(max, 4);
    expect(RIM_LOCK_DEG).toBeCloseTo(max * ratio, 3);
    const trace = new RackTrace(2);
    trace.record(8, 62, 32767);
    trace.record(-8, 62, -32767);
    expect(trace.csv().trim().split("\n").slice(1).map(row => row.split(",")[3])).toEqual(["342.000","-342.000"]);
  });

  it("converts measured rim angles to both front uprights in the released WASM", async () => {
    const bytes = path => readFileSync(new URL("../../assets/" + path, import.meta.url));
    const sim = await Sim.instantiate(new WebAssembly.Module(bytes("practice/ar01.wasm")));
    sim.loadTrack(bytes("tracks/club/track.bin"));
    input.cal = { steer: { id: "rim", axis: 0, rest: 0, ext: -1, right: 1 } };
    input.setSteerSettings({ range: 900 });
    const front = degrees => {
      pads[0].axes[0] = -degrees / 450;
      sim.reset();
      sim.step(quantize(input.sample()).steer, 0, 0, 0);
      return sim.state().wheels.slice(0,2).map(w => w.steer);
    };
    // Subtract the stationary toe, then check the two Ackermann radii.
    const toe = front(0);
    for (const degrees of [-450, -342, -171, -90, -11.4, 0, 11.4, 90, 171, 342, 450]) {
      const central = Math.max(-342, Math.min(degrees, 342)) / 11.4 * Math.PI / 180;
      const angles = front(degrees);
      for (const [i, side] of [-1, 1].entries()) {
        const turn = Math.atan2(Math.sin(central), Math.cos(central) - side * .84 / 2.6 * Math.sin(central));
        expect(Math.abs(angles[i] - toe[i] - turn) * 180 / Math.PI).toBeLessThan(.01);
      }
    }
  });

  it("tracks short and long rims, with end-stop overtravel only on wide bases", () => {
    input.cal = { steer: { id: "rim", axis: 0, rest: .08, ext: -.72, right: .72 } };
    for (const range of [180,270,360,450,540,600,684,720,780,900,1080,1200,1440,1800,2160,2520]) {
      input.setSteerSettings({ range });
      const limit = wheelLockDeg(input.steerSettings);
      expect(limit).toBe(Math.min(342, range/2));
      for (let step = -20; step <= 20; ++step) {
        const degrees = range * step / 40;
        pads[0].axes[0] = .08 - (step > 0 ? .8 : .64) * step / 20;
        const q = input.sample();
        expect(input.rimActive).toBe(true);
        expect(q.rawSteer).toBeCloseTo(degrees / limit, 6);
        expect(rimDeg(q.steer, input.device, limit)).toBeCloseTo(Math.max(-limit, Math.min(limit, degrees)), 5);
      }
    }
    pads[0].connected = false;
    input.sample();
    expect(input.rimActive).toBe(false);
  });

  it.each([720, 780, 900, 1080])("preserves %i degree calibration until the driver selects the car lock", range => {
    localStorage.setItem("sttr-steer-settings", JSON.stringify({ sign2: true, range, invert: true, brakeCurve: 1.4 }));
    const saved = new Input();
    saved.cal = { steer: { id: "rim", axis: 0, rest: 0, ext: -1 } };
    expect(wheelLockDeg(saved.steerSettings)).toBe(Math.min(390, range/2));
    for (const x of [-1, -.5, 0, .23, 1]) {
      pads[0].axes[0] = x;
      expect(saved.sample().rawSteer).toBeCloseTo(x * Math.max(1, range / 780), 7);
    }
    saved.setSteerSettings({ brakeStart: .08 });
    expect(new Input().steerSettings.classicLock).toBe(true);
    saved.setSteerSettings({ classicLock: false });
    expect(saved.sample().rawSteer).toBeCloseTo(range / 684, 7);
    const newer = new Input().steerSettings;
    expect(newer).toMatchObject({ classicLock: false, invert: true, range, brakeStart: .08, brakeCurve: 1.4 });
    expect(wheelLockDeg(newer)).toBe(342);
  });

  it("leaves auto sensitivity, old short ranges and new wide bases on the current profile", () => {
    for (const range of [0, 180, 540, 684, 5000, "900"]) {
      localStorage.setItem("sttr-steer-settings", JSON.stringify({ range }));
      expect(new Input().steerSettings.classicLock).toBe(false);
    }
    input.setSteerSettings({ range: 900 });
    expect(new Input().steerSettings.classicLock).toBe(false);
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
  expect(hud.lapRows[0].slice(19,22)).toEqual(["342.00","",""]);
  expect(hud.lapRows[2].slice(19,23)).toEqual(["342.00","-0.90000",1,"-0.9990"]);
  expect(hud.lapRows[2].slice(51, 55)).toEqual(Array(4).fill("39.00"));
});

it("labels actual wheel sides on the +X start straight even if ABI order changes", () => {
  const quat = [0,Math.SQRT1_2,0,Math.SQRT1_2];
  const wheels = [.84,-.84,.84,-.84].map(z => ({pos:[1.29,.32,z]}));
  expect(driverWheelIndices({quat,wheels})).toEqual([1,0,3,2]);
  expect(driverWheelIndices({quat,wheels:[wheels[1],wheels[0],wheels[3],wheels[2]]})).toEqual([0,1,2,3]);
});
