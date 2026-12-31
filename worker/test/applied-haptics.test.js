import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DriverFeedback } from "../public/js/pedal-guard.js";
import { ABS, OnlinePedals, pedalStamp } from "../public/js/online-pedals.js";
import { DualSenseHaptics, GamepadHaptics, roadContactMask, triggerGrip } from "../public/js/haptics.js";

// Run drawFrame's seat selection and both actuator paths against memory sinks.
// lastBrake/lastThrottle are the immediate preview supplied to the HUD.
const app = readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
const select = app.slice(app.indexOf("const matchForAudio="), app.indexOf("const stabActiveNow ="));
const route = app.slice(app.indexOf("const hasHandheldPad ="), app.indexOf("// Driver Glance Left"));
const stop = { brake: 58982, throttle: 0 }, go = { brake: 0, throttle: 65535 };

function rig() {
  const actuator = { effects: ["trigger-rumble"], playEffect() {}, reset() {} };
  const pad = { connected: true, mapping: "standard", vibrationActuator: actuator };
  const haptics = new GamepadHaptics(), dualSense = new DualSenseHaptics({ opened: true, sendReport() {} });
  const wheels = Array.from({ length: 4 }, (_, i) => ({
    compression: .05, slipAngle: 0, slipRatio: i < 2 ? -1 : 0,
  }));
  const curr = { speed: 40, wheels };
  const context = {
    haptics, dualSense, roadContactMask, triggerGrip, curr, _driverFeedback: new DriverFeedback(),
    input: { activeHandheldPad: () => pad, gamepads: () => [pad], kbAssist: {} },
    lastInputSource: "gamepad", _audioTireUtil: [], drivingPit: {}, photo: {}, roadSample: {},
    gearNow: 3, rpmNow: 3900, started: true, visualOffTrack: false, gridRevNow: false, gridLaunchRpm: 0,
    draftLevelNow: 0, manualShiftNow: false, shiftCueRpm: 7000, scrapeInt: 0, _lastSubBumpstop: 0,
    drsActive: false, flagMode: 0, aiYellowNow: false, document: { hasFocus: () => true },
    livingRoad: false, roadGrain: 0, // the grain of a living road (docs/FFB.md); none on the circuit of these tests
  };
  const frame = new Function(...Object.keys(context), `
    const _hapticsParams = {}, _dsParams = {};
    let now = 1000;
    return ({ race, lastBrake = 0, lastThrottle = 0, idle = false, viewer = false, dtMs = 20,
              wetness = 0, partFlags = 0 }) => {
      now += dtMs;
      const online = { race }, dtSec = dtMs / 1000, lighting = { wetness };
      const _feelParams = { partFlags, tireLoads: [2000, 2000, 2000, 2000] };
      ${select}
      ${route}
      return { pad: _hapticsParams, ds: _dsParams, left: haptics.activeLeftTrigger,
        right: haptics.activeRightTrigger, mode: dualSense.leftTriggerMode };
    };`)(...Object.values(context));
  return { frame, curr };
}

describe("Haptics for the car being driven", () => {
  it.each([0, 1])("uses the applied seat %i for lock and wheelspin despite opposite previews", seat => {
    const { curr, frame } = rig();
    const world = { tick: 10, inputs: [go, go] };
    world.inputs[seat] = stop;
    const race = { phase: "live", seat, world };
    const x = frame({ race, lastThrottle: 1 });
    expect(x.left).toBeGreaterThan(.8);
    expect(x.mode).toBe(6);
    expect(x.ds.frontLock).toBeGreaterThan(.9);
    for (const p of [x.pad, x.ds]) expect(p).toMatchObject({ brake: stop.brake / 65535, throttle: 0 });

    // A predicted car must follow its own inputs even if the sealed car is still braking.
    race.rollback = { world: { tick: 12, inputs: [stop, stop] } };
    race.rollback.world.inputs[seat] = go;
    curr.wheels[2].slipRatio = .5;
    const y = frame({ race, lastBrake: 1, wetness: 1 });
    expect(y.left).toBe(0);
    expect(y.mode).toBe(1);
    for (const p of [y.pad, y.ds]) expect(p).toMatchObject({ brake: 0, throttle: 1 });
    // Same spinning rear, now with the throttle release accepted.
    race.rollback.world.tick++;
    race.rollback.world.inputs[seat] = { brake: 0, throttle: 0 };
    const released = frame({ race, lastThrottle: 1, wetness: 1 });
    expect(y.right).toBeGreaterThan(2 * released.right);
    expect(released.right).toBeGreaterThan(0);
  });

  it("expires held ABS pressure without issuing a new ordinary lock, then resumes on the next tick", () => {
    const { curr, frame } = rig();
    const pedal = new OnlinePedals(), applied = {};
    const world = { tick: 0, inputs: [applied], pedals: [pedal] };
    const race = { phase: "live", world, seat: 0 };
    const apply = () => {
      pedal.apply({ wet: false }, curr, { throttle: 0, brake: 39321, steer: 0, flags: ABS }, applied);
      world.tick++;
    };
    for (const w of curr.wheels) w.slipRatio = 0;
    for (let i = 0; i < 45; i++) apply();
    for (const w of curr.wheels) w.slipRatio = -.22;
    for (let i = 0; i < 12 && applied.brake === 39321; i++) apply();
    const stamp = pedalStamp([pedal]);
    const x = frame({ race });
    expect(x.ds.absActive).toBe(true);
    expect(x.ds.brake).toBe(applied.brake / 65535);
    expect(x.left).toBeGreaterThan(0);
    expect(frame({ race, dtMs: 28 }).mode).toBe(6);
    for (const dtMs of [21, 151]) {
      const held = frame({ race, lastBrake: 1, dtMs });
      expect(held.ds.absActive).toBe(false);
      expect(held.mode).toBe(1);
      expect(held.left).toBe(0);
    }
    expect(pedalStamp([pedal])).toBe(stamp);
    apply();
    expect(frame({ race }).mode).toBe(6);
  });

  it("never substitutes a ghost's or another seat's command during handover", () => {
    const { frame } = rig();
    const world = { tick: 3, inputs: [stop], ghosted: [1, 0] };
    const race = { phase: "live", world, seat: 1 };
    expect(frame({ race, lastBrake: 1 })).toMatchObject({ left: 0, mode: 1 });
    world.inputs.push(go);
    world.tick++;
    const x = frame({ race, lastBrake: 1 });
    expect(x.ds.throttle).toBe(1);
    expect(x.left).toBe(0);
    const held = frame({ race, dtMs: 200, lastThrottle: 1 });
    expect(held.pad.throttle).toBe(0);
    expect(held.ds.throttle).toBe(0);
    expect(frame({ lastThrottle: .64 }).pad.throttle).toBe(.64);
  });

  it("retains local pedals, contact gating and mute on pause or replay", () => {
    const { frame } = rig();
    const race = { phase: "live", seat: 1, world: { tick: 3, inputs: [go, stop] } };
    expect(frame({ race, partFlags: 3 << 10 })).toMatchObject({ left: 0, mode: 1 });
    expect(frame({ race, dtMs: 200, lastBrake: 1 }).left).toBe(0);
    const local = frame({ lastBrake: .71 });
    expect(local.left).toBeGreaterThan(.8);
    expect(local.ds.brake).toBe(.71);
    expect(frame({ race: { ...race, phase: "done" }, lastThrottle: .64 }).pad.throttle).toBe(.64);
    expect(frame({ race, idle: true })).toMatchObject({ left: 0, mode: 0 });
    race.world.tick++;
    expect(frame({ race }).mode).toBe(6);
    expect(frame({ race, viewer: true, lastBrake: 1 })).toMatchObject({ left: 0, mode: 0 });
  });
});
