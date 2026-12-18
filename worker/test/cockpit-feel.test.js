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
});
