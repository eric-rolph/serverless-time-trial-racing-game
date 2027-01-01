import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Input, quantize } from "../public/js/input.js";
import { resetPadTrackers } from "../public/js/gamepad-profiles.js";
import { DriverFeedback } from "../public/js/pedal-guard.js";

const state = {
  speed: 34,
  gear: 4,
  wheels: Array.from({ length: 4 }, () => ({ steer: 0, slipAngle: 0, slipRatio: 0, compression: .05 })),
};
let pads, pad, rim, saved;
beforeEach(() => {
  resetPadTrackers();
  rim = { id: "Fanatec CSL DD", index: 0, connected: true, mapping: "", axes: [0], buttons: [] };
  pad = {
    id: "Nintendo Switch Pro Controller", index: 1, connected: true, mapping: "standard",
    axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })),
  };
  pads = [rim, pad];
  saved = new Map([["sttr-input-cal-v2", JSON.stringify({ steer: { id: rim.id, axis: 0, rest: 0, ext: -1 } })]]);
  vi.stubGlobal("localStorage", {
    getItem: k => saved.get(k) ?? null,
    setItem: (k,v) => saved.set(k,v),
    removeItem: k => saved.delete(k),
  });
  vi.stubGlobal("navigator", { getGamepads: () => pads });
  vi.stubGlobal("addEventListener", vi.fn());
});
afterEach(() => vi.unstubAllGlobals());

// Feed snapshots every 10 ticks. Never poll physical devices or step the car.
function drive(input, ticks, telemetry = state) {
  let raw;
  for (let i = 0; i < ticks; ++i) {
    if (i % 10 === 0) input.beginFrame();
    raw = input.sample(1 / 400, telemetry);
    if (i % 10 === 9 || i === ticks - 1) input.endFrame();
  }
  return { ...quantize(raw), source: raw.source, rim: input.rimActive };
}

it.each([
  ["gas", 7, "normal", false],
  ["brake", 6, "pro", true],
  ["remapped gas", 0, "pro", true],
])("keeps released %s off after a second on an idle rig", (action, index, level, reconnect) => {
  if (reconnect) pads[0] = null;
  const input = new Input();
  if (index === 0) {
    pad.id = "Xbox Series X Controller";
    expect(input.bindings.set("pad", "gas", 0, "south")).toBe(true);
  }
  input.setLevel(level, { device: "pad" });
  const settings = new Map(saved);
  pad.buttons[index] = { pressed: true, value: 1 };
  const pedal = action === "brake" ? "brake" : "throttle";
  expect(drive(input, 200)).toMatchObject({ source: "gamepad", [pedal]: 65535 });
  pad.buttons[index] = { pressed: false, value: 0 };
  pads[0] = rim;
  expect(drive(input, 400)).toMatchObject({ source: "analog", rim: true, throttle: 0, brake: 0 });
  pad.axes[0] = .7;
  expect(drive(input, 1)).toMatchObject({ source: "gamepad", rim: false, throttle: 0, brake: 0 });
  pad.buttons[index] = { pressed: true, value: 1 };
  const fresh = drive(input, 1)[pedal];
  expect(fresh).toBeGreaterThan(0);
  expect(fresh).toBeLessThan(2000);
  expect(saved).toEqual(settings);
});

it.each(["normal", "pro"])("starts %s steering progressively from centre, even after reversing sides", level => {
  pad.id = "Xbox Series X Controller";
  const input = new Input();
  input.setLevel(level, { device: "pad" });
  for (const side of [-1, 1]) {
    pad.axes[0] = -side;
    expect(drive(input, 200).steer * side).toBeGreaterThan(4000);
    pad.axes[0] = 0;
    expect(drive(input, 400)).toMatchObject({ source: "analog", steer: 0 });
    pad.axes[0] = side;
    const first = drive(input, 1);
    expect(first.source).toBe("gamepad");
    expect(first.steer * side).toBeLessThan(0);
    expect(Math.abs(first.steer)).toBeLessThan(800);
  }
});

// On Easy the help answers within one tick, on Normal it lets a wheel go for a moment: these tests are about whose lamp it is.
const tight = input => { for (const device of ["keyboard", "pad", "wheel"]) input.setLevel("easy", { device }); return input; };
const slip = { ...state, wheels: state.wheels.map((w, i) => i < 2 ? w : { ...w, slipRatio: .57 }) };
it.each(["centre", "turning", "brake only"])("clears the pad's traction cue on a %s rig", mode => {
  const input = tight(new Input());
  if (mode === "brake only") input.cal = { brake: { id: rim.id, axis: 0, rest: 0, ext: 1 } };
  const feedback = new DriverFeedback();
  const tc = q => feedback.read(null, 0, input, q.throttle / 65535, q.brake / 65535, false, 2.5).tc;
  pad.buttons[7] = { pressed: true, value: 1 };
  const held = drive(input, 200);
  expect(tc(held)).toBe(false);
  const spinning = drive(input, 1, slip);
  expect(spinning.throttle).toBeLessThan(held.throttle);
  expect(tc(spinning)).toBe(true);
  pad.buttons[7] = { pressed: false, value: 0 };
  if (mode !== "centre") rim.axes[0] = .25;
  const next = drive(input, 1);
  expect(next).toMatchObject({ source: "analog", throttle: 0 });
  expect(tc(next)).toBe(false);
  expect(tc(drive(input, 399))).toBe(false);
});

it("reports only the current accelerator's traction control when the rig takes over from keys", () => {
  const input = tight(new Input());
  rim.axes.push(0, 0);
  input.cal.throttle = { id: rim.id, axis: 1, rest: 0, ext: 1 };
  input.cal.brake = { id: rim.id, axis: 2, rest: 0, ext: 1 };
  input.keys.add("KeyW");
  expect(drive(input, 200).source).toBe("keyboard");
  drive(input, 1, slip);
  expect(input.tcIntervening).toBe(true);
  input.keys.clear();
  rim.axes[0] = .25;
  expect(drive(input, 1)).toMatchObject({ source: "analog", throttle: 0 });
  expect(input.tcIntervening).toBe(false);
  rim.axes[1] = .8;
  expect(drive(input, 200).throttle).toBe(52428);
  expect(input.tcIntervening).toBe(false);
  // At 80% pedal, the first cut is still above the 94% indication
  // threshold. The next cut is a real intervention by the new owner.
  const slight = drive(input, 1, slip);
  expect(slight.throttle).toBeLessThan(52428);
  expect(slight.throttle).toBeGreaterThan(.94 * 52428);
  expect(input.tcIntervening).toBe(false);
  expect(drive(input, 1, slip).throttle).toBeLessThan(.94 * 52428);
  expect(input.tcIntervening).toBe(true);
  // A true keyboard intervention must also survive a shared steering rim.
  input.releaseControls();
  delete input.cal.throttle;
  input.keys.add("KeyW");
  expect(drive(input, 200)).toMatchObject({ source: "analog", throttle: 65535 });
  expect(drive(input, 1, slip).throttle).toBeLessThan(65535);
  expect(input.tcIntervening).toBe(true);
});

it("respects a continuous gamepad release while the saved rim is absent", () => {
  pads[0] = null;
  const input = new Input();
  pad.buttons[6] = { pressed: true, value: 1 };
  expect(drive(input, 200).brake).toBe(65535);
  pad.buttons[6] = { pressed: false, value: 0 };
  const release = drive(input, 1);
  expect(release.source).toBe("gamepad");
  expect(release.brake).toBeGreaterThan(60000);
  expect(release.brake).toBeLessThan(65535);
  expect(drive(input, 100).brake).toBe(0);
});

it("leaves an active rim direct with a shared keyboard pedal and Pro preferences", () => {
  const input = new Input();
  input.setLevel("pro", { device: "keyboard" });
  input.setKbAssist({ proPedals: true, fineGas: .85 });
  pad.axes[0] = 1;
  expect(drive(input, 100).source).toBe("gamepad");
  rim.axes[0] = -.5;
  input.keys.add("KeyW");
  input.keys.add("ShiftLeft");
  expect(drive(input, 200)).toMatchObject({ source: "analog", rim: true, steer: 16384, throttle: 32768 });
  input.setKbAssist({ keyboardOnly: true });
  input.keys.add("KeyW");
  input.keys.add("ShiftLeft");
  expect(drive(input, 200)).toMatchObject({ source: "keyboard", rim: false, steer: 0, throttle: Math.round(.85 * 65535) });
});
