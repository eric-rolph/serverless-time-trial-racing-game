import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Euler, PerspectiveCamera, Quaternion, Vector3 } from "../public/vendor/three.module.js";
import { CockpitFeel, extractChassisAttitude } from "../public/js/cockpit-feel.js";
import { GamepadHaptics } from "../public/js/haptics.js";
import { buildCar } from "../public/js/car.js";
import { Input, sanitizeSteerSettings } from "../public/js/input.js";
import { EngineAudio } from "../public/js/audio.js";

const flatWheels = (c = 0.045) => [
  { compression: c, slipAngle: 0, slipRatio: 0, pos: [0.84, 0, 1.3] },
  { compression: c, slipAngle: 0, slipRatio: 0, pos: [-0.84, 0, 1.3] },
  { compression: c, slipAngle: 0, slipRatio: 0, pos: [0.84, 0, -1.3] },
  { compression: c, slipAngle: 0, slipRatio: 0, pos: [-0.84, 0, -1.3] },
];

describe("CockpitFeel horizon stabilization, neck physics & rack micro-kick", () => {
  it("extracts chassis pitch and roll accurately and stabilizes rapid brake dive", () => {
    const noseDown = new Quaternion().setFromEuler(new Euler(0.08, 0, 0, "YXZ")); // +X rotation pitches +Z down
    const att = extractChassisAttitude(noseDown);
    expect(att.pitch).toBeCloseTo(-0.08, 3);

    const feelLocked = new CockpitFeel();
    const feelRaw = new CockpitFeel();
    const level = new Quaternion();
    // Initialize level at cruise speed
    feelLocked.step({ dtSec: 1 / 60, quat: level, wheels: flatWheels(), speed: 50, horizonLock: 1, headMotion: 0 });
    feelRaw.step({ dtSec: 1 / 60, quat: level, wheels: flatWheels(), speed: 50, horizonLock: 0, headMotion: 0 });

    // Sudden chassis brake dive -> horizonLock=1 counter-rotates pitch upward (+), horizonLock=0 stays 0
    const initialPitch = feelLocked.step({ dtSec: 1 / 60, quat: noseDown, wheels: flatWheels(), speed: 45, horizonLock: 1, headMotion: 0 }).pitchOffset;
    const rawPitch = feelRaw.step({ dtSec: 1 / 60, quat: noseDown, wheels: flatWheels(), speed: 45, horizonLock: 0, headMotion: 0 }).pitchOffset;
    expect(initialPitch).toBeGreaterThan(0.06);
    expect(rawPitch).toBe(0);

    // Sustained grade: after ~2 s of steady downhill, transient pitch adapts so gaze follows the road
    let adaptedPitch = initialPitch;
    for (let i = 0; i < 120; i++) {
      adaptedPitch = feelLocked.step({ dtSec: 1 / 60, quat: noseDown, wheels: flatWheels(), speed: 45, horizonLock: 1, headMotion: 0 }).pitchOffset;
    }
    expect(adaptedPitch).toBeLessThan(initialPitch * 0.4);
  });

  it("excites damped vertical/roll shocks on single-side kerb hits, shift kicks, look-to-apex, and rack kick", () => {
    const feel = new CockpitFeel();
    const q = new Quaternion();
    const w = flatWheels(0.045);
    feel.step({ dtSec: 1 / 60, quat: q, wheels: w, speed: 45, gear: 2, rackNm: 4, headMotion: 1, stableView: false });

    // Strike left-side kerb (slots 1 & 3 compress sharply) + upshift 2 -> 3 + rack torque spike
    const kerbW = flatWheels(0.045);
    kerbW[1].compression = 0.085;
    kerbW[3].compression = 0.082;
    const hit = feel.step({
      dtSec: 1 / 60, quat: q, wheels: kerbW, speed: 45, steer: 0.6, latG: 1.4,
      gear: 3, rackNm: 14, headMotion: 1, stableView: false,
    });
    expect(Math.abs(hit.headY)).toBeGreaterThan(0.002);
    expect(hit.rollOffset).toBeLessThan(-0.004); // left kerb + left turn -> rolls head right (negative rotateZ)
    expect(Math.abs(hit.headZ)).toBeGreaterThan(0.002);
    expect(hit.lookYaw).toBeGreaterThan(0.003);
    expect(Math.abs(hit.rackKick)).toBeGreaterThan(0.005);
    expect(Math.abs(hit.rackKick)).toBeLessThanOrEqual(0.038);

    // Verify corrected physical camera rotation signs on a level chassis:
    // braking (lonG < 0) -> negative rotateX (nods forward/down);
    // left cornering (latG > 0) -> negative rotateZ (head leans right).
    feel.reset();
    feel.step({ dtSec: 1 / 60, quat: q, wheels: w, speed: 45, gear: 3, headMotion: 1, stableView: false });
    const brakeTurn = feel.step({
      dtSec: 1 / 60, quat: q, wheels: w, speed: 45, gear: 3,
      lonG: -2.0, latG: 1.8, headMotion: 1, stableView: false,
    });
    expect(brakeTurn.pitchOffset).toBeLessThan(-0.015);
    expect(brakeTurn.rollOffset).toBeLessThan(-0.015);

    // Deterministic speed-scaled gravel phase advances off-track and resets cleanly
    feel.reset();
    feel.step({ dtSec: 1 / 60, quat: q, wheels: w, speed: 30, offTrack: true, headMotion: 1 });
    expect(feel.gravelPhase).toBeGreaterThan(0);
    feel.reset();
    expect(feel.gravelPhase).toBe(0);

    // Stable view suppresses look-to-apex while retaining crisp bounded suspension shocks (0.52 gain)
    feel.reset();
    feel.step({ dtSec: 1 / 60, quat: q, wheels: w, speed: 45, gear: 2, headMotion: 1, stableView: true });
    const stableHit = feel.step({
      dtSec: 1 / 60, quat: q, wheels: kerbW, speed: 45, steer: 0.8, latG: 1.8,
      gear: 3, headMotion: 1, stableView: true,
    });
    expect(stableHit.lookYaw).toBe(0);
    expect(Math.abs(stableHit.headY)).toBeGreaterThan(0.001);
  });

  it("applies horizon roll blend in placeCockpitEye without leaking tilted camera.up", () => {
    const car = buildCar();
    car.quaternion.setFromEuler(new Euler(0, 0, 0.25)); // 14 deg chassis roll
    const camChassis = new PerspectiveCamera(62, 16 / 9, 0.1, 2400);
    const camHorizon = new PerspectiveCamera(62, 16 / 9, 0.1, 2400);
    const zeroFeel = { headX: 0, headY: 0, headZ: 0, pitchOffset: 0, rollOffset: 0, lookYaw: 0, rackKick: 0 };

    car.userData.placeCockpitEye(camChassis, 0, 0, 62, zeroFeel, 0);
    car.userData.placeCockpitEye(camHorizon, 0, 0, 62, zeroFeel, 1);

    // camera.up MUST be restored to world (0,1,0) after lookAt
    expect(camChassis.up.toArray()).toEqual([0, 1, 0]);
    expect(camHorizon.up.toArray()).toEqual([0, 1, 0]);

    // Horizon-locked camera's local +Y aligns much closer to world +Y than chassis-locked camera
    const upChassis = new Vector3(0, 1, 0).applyQuaternion(camChassis.quaternion);
    const upHorizon = new Vector3(0, 1, 0).applyQuaternion(camHorizon.quaternion);
    expect(upHorizon.y).toBeGreaterThan(upChassis.y + 0.02);
  });

  it("snaps head back on upshift (shiftZ < 0), nods forward on downshift (shiftZ > 0), and uses fast look-to-apex rate across chicane sign flips", () => {
    const feel = new CockpitFeel();
    const q = new Quaternion();
    const w = flatWheels(0.045);

    // Upshift 2 -> 3 drives shiftZ < 0 (driver pushed back into carbon seat)
    feel.step({ dtSec: 1 / 60, quat: q, wheels: w, speed: 55, gear: 2, headMotion: 1, stableView: false });
    const up = feel.step({ dtSec: 1 / 60, quat: q, wheels: w, speed: 55, gear: 3, headMotion: 1, stableView: false });
    expect(feel.shiftZ).toBeLessThan(-0.002);
    expect(up.headZ).toBeLessThan(-0.002);
    expect(feel.pitchShock).toBeGreaterThan(0.001);

    // Downshift 3 -> 2 drives shiftZ > 0 (driver pitches forward under engine braking)
    feel.reset();
    feel.step({ dtSec: 1 / 60, quat: q, wheels: w, speed: 55, gear: 3, headMotion: 1, stableView: false });
    const down = feel.step({ dtSec: 1 / 60, quat: q, wheels: w, speed: 55, gear: 2, headMotion: 1, stableView: false });
    expect(feel.shiftZ).toBeGreaterThan(0.002);
    expect(down.headZ).toBeGreaterThan(0.002);
    expect(feel.pitchShock).toBeLessThan(-0.001);

    // Chicane left <-> right sign flip uses fast 10.5 turn-in rate even when |apexTarget| < |lookYaw|
    feel.reset();
    const dt = 1 / 60;
    for (let i = 0; i < 30; i++) {
      feel.step({ dtSec: dt, quat: q, wheels: w, speed: 45, steer: 0.9, latG: 1.8, gear: 3, headMotion: 1, stableView: false });
    }
    const prevYaw = feel.lookYaw;
    expect(prevYaw).toBeGreaterThan(0.06);

    // Snap opposite direction with smaller magnitude target than |prevYaw|
    const steerOpp = -0.4;
    const latOpp = -0.4;
    const steerCue = -Math.pow(0.4, 0.90);
    const expectedTarget = steerCue * 0.074 + latOpp * 0.019;
    expect(Math.abs(expectedTarget)).toBeLessThan(Math.abs(prevYaw));
    expect(expectedTarget * prevYaw).toBeLessThan(0);

    const flipped = feel.step({
      dtSec: dt, quat: q, wheels: w, speed: 45, steer: steerOpp, latG: latOpp,
      gear: 3, headMotion: 1, stableView: false,
    });
    const expectedFast = prevYaw + (expectedTarget - prevYaw) * (1 - Math.exp(-10.5 * dt));
    const expectedSlow = prevYaw + (expectedTarget - prevYaw) * (1 - Math.exp(-7.2 * dt));
    expect(flipped.lookYaw).toBeCloseTo(expectedFast, 6);
    expect(Math.abs(flipped.lookYaw - prevYaw)).toBeGreaterThan(Math.abs(expectedSlow - prevYaw) + 0.003);
  });
});

describe("GamepadHaptics dual-rumble feedback", () => {
  it("drives strong motor on kerb/impact and weak motor on front brake lockup, silencing on stop/idle", () => {
    const haptics = new GamepadHaptics();
    const calls = [];
    const reset = vi.fn();
    const pad = {
      connected: true,
      mapping: "standard",
      vibrationActuator: {
        playEffect: vi.fn((type, opts) => calls.push({ type, ...opts })),
        reset,
      },
    };
    const state = { speed: 40, wheels: flatWheels(0.045) };
    haptics.update({ pads: [pad], state, gear: 3, dtSec: 1 / 60, nowMs: 100 });
    expect(calls).toHaveLength(0); // calm road -> no spurious vibration

    // Kerb hit + front lockup
    const hitState = { speed: 40, wheels: flatWheels(0.045) };
    hitState.wheels[0].compression = 0.082;
    hitState.wheels[1].slipRatio = -0.65;
    haptics.update({ pads: [pad], state: hitState, gear: 3, dtSec: 1 / 60, nowMs: 150 });
    expect(calls).toHaveLength(1);
    expect(calls[0].type).toBe("dual-rumble");
    expect(calls[0].strongMagnitude).toBeGreaterThan(0.15);
    expect(calls[0].weakMagnitude).toBeGreaterThan(0.2);

    // Pausing / idling immediately silences the controller
    haptics.update({ pads: [pad], state: hitState, gear: 3, dtSec: 1 / 60, idle: true, nowMs: 200 });
    expect(reset).toHaveBeenCalledOnce();

    // Wet-aware threshold bite starts earlier (-0.09 pulses on wet, stays quiet below dry onset -0.075)
    calls.length = 0;
    const wetThreshState = { speed: 40, wheels: flatWheels(0.045) };
    wetThreshState.wheels[0].slipRatio = -0.095;
    haptics.update({ pads: [pad], state: wetThreshState, gear: 3, dtSec: 1 / 60, wetness: 0.9, nowMs: 300 });
    expect(calls).toHaveLength(1);
    expect(calls[0].weakMagnitude).toBeGreaterThan(0.02);

    calls.length = 0;
    const mildDryState = { speed: 40, wheels: flatWheels(0.045) };
    mildDryState.wheels[0].slipRatio = -0.075;
    haptics.update({ pads: [pad], state: mildDryState, gear: 3, dtSec: 1 / 60, wetness: 0, nowMs: 400 });
    expect(calls).toHaveLength(0);
  });

  it("drives trigger-rumble leftTrigger on braking lockup and rightTrigger on rear slip, resets on stop(), and caches rejected actuators", async () => {
    const haptics = new GamepadHaptics();
    const calls = [];
    const reset = vi.fn();
    const triggerAct = {
      effects: ["dual-rumble", "trigger-rumble"],
      playEffect: vi.fn((type, opts) => {
        calls.push({ type, ...opts });
        return Promise.resolve();
      }),
      reset,
    };
    const pad = { connected: true, mapping: "standard", vibrationActuator: triggerAct };

    // Front braking lockup -> leftTrigger activates cleanly
    const lockState = { speed: 45, wheels: flatWheels(0.05) };
    lockState.wheels[0].slipRatio = -0.58;
    haptics.update({ pads: [pad], state: lockState, gear: 3, brake: 0.85, throttle: 0, dtSec: 1 / 60, nowMs: 100 });
    expect(calls).toHaveLength(1);
    expect(calls[0].type).toBe("trigger-rumble");
    expect(calls[0].leftTrigger).toBeGreaterThan(0.25);
    expect(calls[0].rightTrigger).toBe(0);

    // Rear traction wheelspin -> rightTrigger activates cleanly
    calls.length = 0;
    const spinState = { speed: 35, wheels: flatWheels(0.055) };
    spinState.wheels[2].slipRatio = 0.32;
    haptics.update({ pads: [pad], state: spinState, gear: 2, brake: 0, throttle: 0.95, dtSec: 1 / 60, nowMs: 200 });
    expect(calls).toHaveLength(1);
    expect(calls[0].type).toBe("trigger-rumble");
    expect(calls[0].rightTrigger).toBeGreaterThan(0.25);
    expect(calls[0].leftTrigger).toBe(0);

    // stop() clears both trigger channels and silences the actuator
    haptics.stop();
    expect(haptics.activeLeftTrigger).toBe(0);
    expect(haptics.activeRightTrigger).toBe(0);
    expect(reset).toHaveBeenCalledOnce();

    // Rejected trigger-rumble actuator is cached in _noTriggerRumble and falls back to dual-rumble
    const rejectCalls = [];
    const rejectAct = {
      effects: ["dual-rumble", "trigger-rumble"],
      playEffect: vi.fn((type, opts) => {
        rejectCalls.push({ type, ...opts });
        if (type === "trigger-rumble") return Promise.reject(new Error("unsupported"));
        return Promise.resolve();
      }),
    };
    const rejectPad = { connected: true, mapping: "standard", vibrationActuator: rejectAct };
    const rejHaptics = new GamepadHaptics();
    rejHaptics.update({ pads: [rejectPad], state: lockState, gear: 3, brake: 0.85, dtSec: 1 / 60, nowMs: 300 });
    await Promise.resolve();
    await Promise.resolve();

    expect(rejHaptics._noTriggerRumble.has(rejectAct)).toBe(true);
    expect(rejectCalls.some((c) => c.type === "trigger-rumble")).toBe(true);
    expect(rejectCalls.some((c) => c.type === "dual-rumble")).toBe(true);

    // Subsequent updates bypass trigger-rumble and go straight to dual-rumble
    rejectCalls.length = 0;
    rejHaptics.update({ pads: [rejectPad], state: lockState, gear: 3, brake: 0.85, dtSec: 1 / 60, nowMs: 400 });
    expect(rejectCalls).toHaveLength(1);
    expect(rejectCalls[0].type).toBe("dual-rumble");
  });

  it("suppresses phantom kerb-rebound lockWeak when brake is released and modulates lockWeak with ABS pulse on DualSense/standard pads", () => {
    const haptics = new GamepadHaptics();
    const calls = [];
    const dualSensePad = {
      connected: true,
      mapping: "standard",
      vibrationActuator: {
        effects: ["dual-rumble"],
        playEffect: vi.fn((type, opts) => {
          calls.push({ type, ...opts });
          return Promise.resolve();
        }),
        reset: vi.fn(),
      },
    };

    // 1. Kerb rebound transient negative slip on partially unloaded front wheel with brake: 0
    //    must suppress lockWeak completely (no phantom brake-lockup buzz off-brake).
    const reboundState = { speed: 45, wheels: flatWheels(0.020) };
    reboundState.wheels[0].slipRatio = -0.14;
    haptics.update({ pads: [dualSensePad], state: reboundState, gear: 3, brake: 0, throttle: 0.5, dtSec: 1 / 60, nowMs: 100 });
    expect(calls).toHaveLength(0);

    // Same slip WITH active braking produces genuine threshold-bite lockWeak
    haptics.update({ pads: [dualSensePad], state: reboundState, gear: 3, brake: 0.5, throttle: 0, dtSec: 1 / 60, nowMs: 200 });
    expect(calls).toHaveLength(1);
    expect(calls[0].type).toBe("dual-rumble");
    expect(calls[0].weakMagnitude).toBeGreaterThan(0.02);

    // Severe negative slip with brake: 0 stays bounded to scrubWeak (~0.38), never firing lockWeak (~0.61)
    calls.length = 0;
    const heavySlipState = { speed: 45, wheels: flatWheels(0.046) };
    heavySlipState.wheels[0].slipRatio = -0.80;
    haptics.update({ pads: [dualSensePad], state: heavySlipState, gear: 3, brake: 0, throttle: 0, dtSec: 1 / 60, nowMs: 300 });
    expect(calls).toHaveLength(1);
    const noBrakeWeak = calls[0].weakMagnitude;
    expect(noBrakeWeak).toBeLessThanOrEqual(0.385);

    // 2. Under active braking + absActive on DualSense (dual-rumble-only), lockWeak modulates at 18 Hz
    haptics.stop();
    calls.length = 0;
    // dt = 1/72 s -> absPhase = pi/2 (sin = +1, absPulse = 1.0 peak)
    haptics.update({ pads: [dualSensePad], state: heavySlipState, gear: 3, brake: 0.9, throttle: 0, absActive: true, dtSec: 1 / 72, nowMs: 400 });
    // dt = 1/36 s -> absPhase = 3pi/2 (sin = -1, absPulse = 0.45 trough)
    haptics.update({ pads: [dualSensePad], state: heavySlipState, gear: 3, brake: 0.9, throttle: 0, absActive: true, dtSec: 1 / 36, nowMs: 500 });
    // dt = 1/36 s -> absPhase = pi/2 (sin = +1, absPulse = 1.0 peak again)
    haptics.update({ pads: [dualSensePad], state: heavySlipState, gear: 3, brake: 0.9, throttle: 0, absActive: true, dtSec: 1 / 36, nowMs: 600 });

    expect(calls).toHaveLength(3);
    expect(calls.every((c) => c.type === "dual-rumble")).toBe(true);
    const [peak1, trough, peak2] = calls.map((c) => c.weakMagnitude);
    expect(peak1).toBeGreaterThan(0.55);
    expect(trough).toBeLessThan(peak1 - 0.15);
    expect(peak2).toBeCloseTo(peak1, 4);
  });
});

describe("iRacing Brake Force Factor (brakeCurve) & pre-limit tire audio", () => {
  let db, pads;
  beforeEach(() => {
    db = new Map();
    pads = [];
    vi.stubGlobal("localStorage", {
      getItem: (k) => (db.has(k) ? db.get(k) : null),
      setItem: (k, v) => db.set(k, String(v)),
      removeItem: (k) => db.delete(k),
    });
    vi.stubGlobal("addEventListener", vi.fn());
    vi.stubGlobal("navigator", { getGamepads: () => pads });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("keeps brakeCurve=1 linear by default and shapes trail-braking progressively when > 1", () => {
    expect(sanitizeSteerSettings({ brakeCurve: NaN }).brakeCurve).toBe(1);
    expect(sanitizeSteerSettings({ brakeCurve: 9 }).brakeCurve).toBe(1);
    expect(sanitizeSteerSettings({ brakeCurve: 2.0 }).brakeCurve).toBe(2.0);

    pads.push({
      id: "Pad", index: 0, connected: true, mapping: "standard", timestamp: 10,
      axes: [0, 0, 0, 0],
      buttons: Array.from({ length: 8 }, (_, i) => ({ pressed: false, value: i === 6 ? 0.5 : 0 })),
    });
    const input = new Input();
    expect(input.sample(1 / 400).brake).toBeCloseTo(0.5, 5);
    input.setSteerSettings({ brakeCurve: 2.0 });
    expect(input.sample(1 / 400).brake).toBeCloseTo(0.25, 5);

    // Also applies to calibrated rig pedals
    input.cal = { brake: { id: "Pad", axis: 1, rest: 0, ext: 1 } };
    pads[0].axes[1] = 0.5;
    expect(input.sample(1 / 400).brake).toBeCloseTo(0.25, 5);
  });

  it("emits pre-limit rubber bite before howl peaks and distinguishes front vs rear slip", () => {
    class Param {
      value = 0;
      cancelScheduledValues() {}
      setValueAtTime(v) { this.value = v; }
      setTargetAtTime(v) { this.value = v; }
      linearRampToValueAtTime(v) { this.value = v; }
      exponentialRampToValueAtTime(v) { this.value = v; }
    }
    const mkNode = () => ({
      connect: (t) => t, disconnect() {}, start() {}, stop() {},
      frequency: new Param(), gain: new Param(), Q: new Param(), pan: new Param(), playbackRate: new Param(),
    });
    vi.stubGlobal("AudioContext", class {
      currentTime = 1; sampleRate = 44100; state = "running"; destination = mkNode();
      createBuffer = (_, n) => ({ getChannelData: () => new Float32Array(n) });
      createBufferSource = mkNode; createGain = mkNode; createWaveShaper = mkNode;
      createBiquadFilter = mkNode; createOscillator = mkNode; createStereoPanner = mkNode;
      createDynamicsCompressor = () => ({ ...mkNode(), threshold: {}, knee: {}, ratio: {}, attack: {}, release: {} });
    });

    const audio = new EngineAudio();
    audio.start();
    const sim = { rpm: () => 5500, gear: () => 3, tireTemp: () => 85 };
    const state = { tick: 100, speed: 35, quat: [0, 0, 0, 1], wheels: flatWheels(0.05) };

    // Front pre-limit slip (0.68 of peak angle ~0.092 rad) while howl hasn't started yet (<0.74)
    state.wheels[0].slipAngle = 0.092;
    state.wheels[1].slipAngle = 0.092;
    audio.update(state, 0.2, sim, 16, false, false, 0.2, "cockpit");
    expect(audio.tires[0].bite.level.value).toBeGreaterThan(0.03);
    expect(audio.tires[0].howl.level.value).toBe(0);
    expect(audio.brakePad.level.value).toBeGreaterThan(0.01);
    expect(audio.roadGrain.level.value).toBeGreaterThan(0.005);
    // Front bite frequency stays distinctly higher than rear bite frequency
    expect(audio.tires[0].bite.frequency.value).toBeGreaterThan(audio.tires[2].bite.frequency.value + 350);
  });

  it("fixes countersteer look-to-apex sign, exposes banking gradeRoll, and reacts to 400 Hz damage/scrape cues", () => {
    const cf = new CockpitFeel();
    // Right-hand corner (latG < 0 -> -X toward right apex, velSlip > 0 tail sliding left) with left countersteer (steer > 0):
    // driver must keep gazing INTO the right corner / velocity vector (negative lookYaw), NOT snap left!
    const qLevel = { x: 0, y: 0, z: 0, w: 1 };
    const wheels = flatWheels(0.05);
    wheels[2].slipAngle = -0.22;
    wheels[3].slipAngle = -0.22;
    let out;
    for (let i = 0; i < 40; i++) {
      out = cf.step({
        dtSec: 0.016, quat: qLevel, wheels, speed: 42, latG: -1.4, lonG: 0,
        steer: 0.35, gear: 3, rackNm: 6, velSlip: 0.18,
      });
    }
    expect(out.lookYaw).toBeLessThan(0);

    // Banked chassis exposes finite gradeRoll and resets cleanly to 0
    const s = Math.sin(0.07), c = Math.cos(0.07);
    const qBank = { x: 0, y: 0, z: s, w: c };
    for (let i = 0; i < 60; i++) {
      out = cf.step({ dtSec: 0.016, quat: qBank, wheels, speed: 35, latG: 0, lonG: 0, steer: 0, gear: 3 });
    }
    expect(Math.abs(out.gradeRoll)).toBeGreaterThan(0.05);
    cf.reset();
    expect(cf.out.gradeRoll).toBe(0);

    // 400 Hz scrape & bumpstop shock inject finite cockpit head & rack cues
    const shockOut = cf.step({
      dtSec: 0.016, quat: qLevel, wheels, speed: 48, latG: 0, lonG: 0, steer: 0, gear: 4,
      subtickShock: { maxVel: 2.2, bumpstop: 0.85, asymVel: 1.5 },
      scrapeIntensity: 0.7, wheelDamage: [0.6, 0, 0, 0], engineDamage: 0.5,
    });
    expect(Number.isFinite(shockOut.headY)).toBe(true);
    expect(Math.abs(shockOut.rackKick)).toBeGreaterThan(0.001);
  });
});
