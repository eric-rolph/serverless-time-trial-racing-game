import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Input, quantize } from "../public/js/input.js";
import { OnlineControls } from "../public/js/online-controls.js";

let now, pads, poll;
beforeEach(() => {
  now = 1000;
  pads = [];
  poll = vi.fn(() => pads);
  vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
  vi.stubGlobal("addEventListener", vi.fn());
  vi.stubGlobal("navigator", { getGamepads: poll });
  vi.spyOn(performance, "now").mockImplementation(() => now);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function device(id = "Pad", index = 0) {
  return { id, index, mapping: "standard", connected: true, axes: [0, 0, 0, 0], timestamp: 980,
    buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) };
}

function controls() {
  const input = new Input();
  input.setLevel("pro", { device: "pad" });
  input.setLevel("pro", { device: "wheel" });
  input.setLevel("pro", { device: "touch" });
  input.setOnlineDriving(true);
  input.beginFrame();
  input.sampleOnline(.025, null, 1000, true);
  input.endFrame();
  return input;
}

function sample(input, start = 1025, end = 1150) {
  const groups = [];
  now = end + 1;
  input.beginFrame();
  for (let t = start; t <= end; t += 25) {
    const q = input.sampleOnline(.025, null, t, t === end);
    groups.push({ source: q.source, ...quantize(q) });
  }
  input.endFrame();
  return groups;
}

it("uses one hardware read for six groups, including a trigger changed in place", () => {
  const pad = device();
  pads.push(pad);
  const input = controls();
  poll.mockClear();
  pad.timestamp = 1101;
  pad.buttons[6].value = 1;
  const q = sample(input);
  expect(q.map(g => g.brake > 0)).toEqual([false, false, false, false, true, true]);
  expect(q[5].source).toBe("gamepad");
  expect(poll).toHaveBeenCalledTimes(1);
});

it("observes a released trigger and a disconnect between two draws", () => {
  const pad = device();
  pad.buttons[7].value = 1;
  pads.push(pad);
  const input = controls();
  poll.mockClear();
  const timed = () => {
    now += 25;
    input.observeOnlineHardware();
    return quantize(input.sampleOnline(.025, null, now, true)).throttle;
  };
  expect(timed()).toBe(65535);
  pad.timestamp = 1032;
  pad.buttons[7].value = 0;
  expect(timed()).toBe(0);
  pad.timestamp = 1055;
  pad.buttons[7].value = 1;
  expect(timed()).toBe(65535);
  pads.pop();
  expect(timed()).toBe(0);
  expect(poll).toHaveBeenCalledTimes(4);
});

it("forgets the old press when a pad reconnects in the same slot between polls", () => {
  const pad = { ...device("054c-0ce6-DualSense"), mapping: "", axes: [0,0,0,-1,-1,0] };
  pads.push(pad);
  const input = controls();
  pad.axes[4] = 1;
  pad.timestamp = 1020;
  expect(sample(input, 1025, 1025)[0].throttle).toBe(65535);
  const disconnect = addEventListener.mock.calls.find(([event]) => event === "gamepaddisconnected");
  disconnect?.[1]({ gamepad: pad });
  pads[0] = { ...pad, timestamp: 1070, axes: [0,0,0,0,0,0] };
  const groups = sample(input, 1050, 1075);
  expect(groups.map(q => [q.throttle, q.brake])).toEqual([[0,0], [0,0]]);
});

it("keeps steering and pedal deadlines separate across two bound USB devices", () => {
  const wheel = device("WebHID Wheel");
  const pedals = device("WebHID Pedals", 1);
  pads.push(wheel, pedals);
  const input = controls();
  input.cal = { steer: { id: wheel.id, axis: 0, rest: 0, ext: -1 },
    brake: { id: pedals.id, axis: 1, rest: 0, ext: 1 } };
  wheel.axes[0] = -.5;
  wheel.timestamp = 1032;
  pedals.axes[1] = .75;
  pedals.timestamp = 1098;
  const q = sample(input);
  expect(q.map(g => g.steer > 0)).toEqual([false, true, true, true, true, true]);
  expect(q.map(g => g.brake)).toEqual([0, 0, 0, 49151, 49151, 49151]);
  pads.pop();
  expect(sample(input, 1175, 1175)[0].brake).toBe(0);
});

it.each([0, 980, undefined, 1.8e12])("limits a fresh reading without a usable device time (%s) to the newest group", stamp => {
  const pad = device();
  pads.push(pad);
  const input = controls();
  pad.timestamp = stamp;
  pad.buttons[7].value = 1;
  expect(sample(input).map(g => g.throttle > 0)).toEqual([false, false, false, false, false, true]);
});

it("preserves a touch press and release inside a stall and drops old edges on rematch", () => {
  const input = controls();
  now = 1150;
  input.setTouch({ brake: 1, at: 1030 });
  input.setTouch({ brake: 0, at: 1090 });
  input.touchButtons(true, false, false, false, 1101);
  input.touchButtons(false, false, false, false, 1135);
  const q = sample(input);
  expect(q.map(g => g.brake > 0)).toEqual([false, true, true, false, false, false]);
  expect(q.map(g => !!(g.flags & 2))).toEqual([false, false, false, false, true, false]);
  input.setTouch({ brake: 1, at: 1151 });
  input.releaseControls();
  input.setOnlineDriving(false);
  expect(input.onlineControls).toBeNull();
  input.setOnlineDriving(true);
  expect(sample(input, 1175, 1175)[0].brake).toBe(0);
});

it("places a quick reverse tap in one online command without moving it into earlier commands", () => {
  const input = controls();
  now = 1150;
  input.touchButtons(false, true, false, false, 1060);
  input.touchButtons(false, false, false, false, 1067);
  expect(sample(input).map(g => g.flags & 4)).toEqual([0, 0, 4, 0, 0, 0]);
  input.touchButtons(false, true, false, false, 1151);
  input.releaseControls();
  input.setOnlineDriving(false);
  input.setOnlineDriving(true);
  expect(sample(input, 1175, 1175)[0].flags & 4).toBe(0);
});

it("refuses an early shift to first on the online path without replaying it at rest", () => {
  const input = controls();
  vi.spyOn(input, "simGear").mockReturnValue(0);
  const first = speed => {
    now += 25;
    input.beginFrame();
    const out = quantize(input.sampleOnline(.025, { speed }, now, true)).flags & 2;
    input.endFrame();
    return out;
  };
  input.touchButtons(true, false, false, false, now + 1);
  expect(first(3)).toBe(0);
  expect(first(0)).toBe(0);
  input.touchButtons(false, false, false, false, now + 1);
  expect(first(.25)).toBe(0);
  input.touchButtons(true, false, false, false, now + 1);
  expect(first(.25)).toBe(2);
});

it.each([0, 1])("retains a refused paddle through empty groups and replug in gear %i", gear => {
  const pad = device();
  pads.push(pad);
  const input = controls();
  input.attachSim({ gear: () => gear });
  const paddle = pad.buttons[gear ? 4 : 5];
  function next(held, speed = 0) {
    now += 25;
    pad.timestamp = now - 1;
    paddle.pressed = held;
    input.beginFrame();
    const flags = quantize(input.sampleOnline(.025, { speed }, now, true)).flags & 6;
    input.endFrame();
    return flags;
  }
  expect(next(true, 2)).toBe(0);
  input.releaseControls();
  pad.connected = false;
  pads.push(device(pad.id, 1)); // an idle second pad cannot release the first
  expect(next(true)).toBe(0);
  pads.pop();
  pad.connected = true;
  expect(next(true)).toBe(0);
  pad.connected = false;
  expect(next(true)).toBe(0);
  pad.connected = true;
  pad.index = 3; // a new browser slot, same held button
  expect(next(true)).toBe(0);
  expect(next(false)).toBe(0);
  expect(next(true)).toBe(gear ? 4 : 2);
});

it("snapshots touch buttons and direct shifter bits without rewriting older groups", () => {
  const input = controls();
  now = 1150;
  input.touchKeys("steerRight", true, false, false, 1080);
  input.hidShifts = () => 4;
  const q = sample(input);
  expect(q.slice(0, 3).every(g => g.steer === 0 && g.throttle === 0)).toBe(true);
  expect(q[4].steer).toBeLessThan(0);
  expect(q[5].throttle).toBeGreaterThan(0);
  expect(q.map(g => !!(g.flags & 4))).toEqual([false, false, false, false, false, true]);
});

it("retains a timestamped hardware update after, but never before, its deadline", () => {
  const clock = new OnlineControls({ live: false });
  const pad = device();
  pad.timestamp = 1007;
  clock.observePads([pad], 0, 1010);
  clock.sample(1000, true);
  expect(clock.pads).toHaveLength(0);
  clock.sample(1025, true);
  expect(clock.pads[0].timestamp).toBe(1007);
  for (let t = 1030; t < 2000; ++t) clock.observeTouch({ live: true, at: t }, t, t);
  expect(clock.touch.queue.length).toBeLessThanOrEqual(128);
  expect(clock.sample(2000, true).at).toBe(1999);
});
