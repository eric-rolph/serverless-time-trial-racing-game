// simulator-grade cockpit head physics, vestibulo-ocular horizon stabilization,
// 4-corner suspension shock impulses, sequential shift torque kick, and visual
// steering-column micro-feedback. Read-only on simulation state; zero per-frame
// allocations; zero effect on physics or replay determinism.
import { contactPulse, travelSlip } from "./wheel-contact.js";
import { kerbBeat, roadContactMask } from "./haptics.js";
import { gazeInto, wheelForBend } from "./onboard-motion.js";
import { SeatBody } from "./seat-body.js";
import * as THREE from "../vendor/three.module.js";

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const DEG = 180 / Math.PI;
const finite = (v, fallback = 0) => (Number.isFinite(v) ? v : fallback);
// The AR-01 corners at up to 2.9 g and brakes at 3.7 g. The head follows small
// loads in full and big ones less and less, so that the view never swings
// further than a driver can look through.
const headLoad = (g) => g / Math.sqrt(1 + (g / 3.6) * (g / 3.6));
const CAR_WEIGHT = 7800, AIR = 4; // N, and N for each (m/s)^2: measured from the seat over a lap of Raven Bluff
// How hard each kind of kerb (road-things.js, kerbBelow) knocks on the seat: none, flat paint, teeth, rumble strip, sausage
const KERB_KNOCK = [0, 0.4, 0.9, 0.5, 1];
const applyDeadzone = (v, dz) => (Math.abs(v) < dz ? 0 : v - Math.sign(v) * dz);

// Scratch math objects (module-level, never allocated per frame)
const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();
const _up = new THREE.Vector3();
const _flatFwd = new THREE.Vector3();
const _flatRight = new THREE.Vector3();
const _worldUp = new THREE.Vector3(0, 1, 0);

/** Extract chassis pitch (rad, nose-up positive) and roll (rad, right-down positive)
 *  relative to world gravity from a chassis world quaternion (zero allocs). */
export function extractChassisAttitude(quat, out = { pitch: 0, roll: 0 }) {
  _fwd.set(0, 0, 1).applyQuaternion(quat);
  _up.set(0, 1, 0).applyQuaternion(quat);
  // Pitch: elevation angle of chassis forward axis above world horizontal
  out.pitch = Math.asin(clamp(_fwd.y, -0.999, 0.999));
  // Horizontal heading frame perpendicular to worldUp
  _flatFwd.set(_fwd.x, 0, _fwd.z);
  const fl = _flatFwd.length();
  if (fl > 1e-4) {
    _flatFwd.multiplyScalar(1 / fl);
    // Local +X in Three.js chassis is driver LEFT (up x forward = left)
    _flatRight.crossVectors(_worldUp, _flatFwd).normalize(); // world-horizontal LEFT
    _right.set(1, 0, 0).applyQuaternion(quat); // chassis LEFT
    // Positive roll = car leans right (left side rises -> _right.y > 0)
    const sinR = clamp(_right.y, -1, 1);
    const cosR = clamp(_up.y, -1, 1);
    out.roll = Math.atan2(sinR, Math.max(0.05, cosR));
  } else {
    out.roll = 0;
  }
  return out;
}

export class CockpitFeel {
  constructor() {
    this.attitude = { pitch: 0, roll: 0 };
    this.out = {
      headX: 0,
      headY: 0,
      headZ: 0,
      pitchOffset: 0,
      rollOffset: 0,
      lookYaw: 0,
      eyeX: 0, // cockpit and helmet: the driver's own body (seat-body.js), m and rad; the rest is for the cameras on the car
      eyeY: 0,
      eyeZ: 0,
      eyePitch: 0,
      eyeYaw: 0,
      eyeRoll: 0,
      eyeBank: 0,
      eyeSteady: 0, // how steady the horizon is held just now, 0 to 1
      rimHum: 0, // how far the drawn wheel trembles upwards, m
      rackKick: 0,
      gradeRoll: 0,
      shiftFovKick: 0,
      kerbRollShock: 0,
      rearSlipAvg: 0,
      lockBuzzEnv: 0,
    };
    this.prevComp = new Float32Array(4);
    this._compDelta = new Float64Array(4);
    this._springs = new Float64Array(4);
    this._headScale = 0.65;
    this.body = new SeatBody();
    this._seat = { dt: 0, latG: 0, lonG: 0, pitch: 0, roll: 0, gaze: 0, moving: 0, strength: 0, steady: 0, idle: true, speed: 0, carried: 1, rough: 0, tow: 0, slide: 0, tired: 0, strapped: true };
    this.reset();
  }

  reset() {
    this.initialized = false;
    this._headScale = 0.65;
    this.prevGear = null;
    this.prevRackNm = 0;
    this.prevComp.fill(0);
    // Vestibular grade trackers (follow sustained hills/camber smoothly while
    // rejecting fast brake-dive, throttle-squat, and kerb-roll transients).
    this.gradePitch = 0;
    this.gradeRoll = 0;
    // 2nd-order damped spring-mass states (position + velocity)
    this.heave = 0;
    this.heaveVel = 0;
    this.rollShock = 0;
    this.rollShockVel = 0;
    this.pitchShock = 0;
    this.pitchShockVel = 0;
    this.shiftZ = 0;
    this.shiftZVel = 0;
    this.latPos = 0;
    this.latVel = 0;
    this.lonPos = 0;
    this.lonVel = 0;
    this.lookYaw = 0;
    this.body.reset();
    this._springs.fill(0);
    this.rough = this.stopHeld = 0;
    this.kerbSide = null; this.kerbOff = this.kerbBeats = 0;
    this.tumble = 0;
    this.rackKick = 0;
    this.rackKickVel = 0;
    this.gravelPhase = 0;
    this.aeroPhase = 0;
    this.buzzPhase = 0;
    this.enginePhase = 0;
    this.draftPhase = 0;
    this.scrapePhase = 0;
    this.wheelDmgPhase = 0;
    this.flatSpotPhase = 0;
    this.misfirePhase = 0;
    this.kerbBuzzEnv = 0;
    this.kerbBuzzSide = 0;
    this.shiftFovKick = 0;
    this.out.headX = 0;
    this.out.headY = 0;
    this.out.headZ = 0;
    this.out.pitchOffset = 0;
    this.out.rollOffset = 0;
    this.out.lookYaw = 0;
    this.out.eyeX = this.out.eyeY = this.out.eyeZ = this.out.eyePitch = this.out.eyeYaw = this.out.eyeRoll = this.out.eyeBank = this.out.rimHum = 0;
    this.out.rackKick = 0;
    this.out.gradeRoll = 0;
    this.out.shiftFovKick = 0;
    this.out.kerbRollShock = 0;
    this.out.rearSlipAvg = this.out.lockBuzzEnv = 0;
  }

  /** Zero-allocation high-G crash whiplash impulse in chassis-local coordinates
   *  (+X left, +Y up, +Z forward; localDir = inward crush / chassis delta-V vector,
   *  e.g. frontal wall strike -> (0, 0, -1); severity ~ 0..1.5). Tightly clamped so
   *  helmet motion never clips outside the Halo or cockpit tub. */
  triggerImpact(localDirX = 0, localDirY = 0, localDirZ = -1, severity = 0) {
    const rawSev = finite(severity, 0);
    if (rawSev <= 0.005) return;
    const sev = clamp(rawSev, 0, 1.5);
    let dx = finite(localDirX, 0);
    let dy = finite(localDirY, 0);
    let dz = finite(localDirZ, -1);
    const len = Math.hypot(dx, dy, dz);
    if (len > 1e-4) {
      const inv = 1 / len;
      dx *= inv;
      dy *= inv;
      dz *= inv;
    } else {
      dx = 0;
      dy = 0;
      dz = -1;
    }
    const amp = Math.pow(sev, 0.82);
    const headScale = clamp(finite(this._headScale, 0.65), 0, 1);
    // Head/neck inertia lags opposite chassis delta-V (scaled by headMotion / stableView
    // while keeping steering-column rackKickVel at 100% tactile strength):
    //   frontal hit (dz < 0) -> head whips forward (+lonVel) & nods down (-pitchShockVel)
    //   left hit    (dx < 0) -> head whips left (+latVel) & rolls left (-rollShockVel -> +rollOffset)
    //   bottom-out  (dy > 0) -> head compresses down (-heaveVel)
    const latKick = -dx * 0.42 * amp * headScale;
    const lonKick = -dz * 0.48 * amp * headScale;
    const heaveKick = (-dy * 0.34 - Math.abs(dz) * 0.09 - Math.abs(dx) * 0.06) * amp * headScale;
    const pitchKick = (dz * 1.45 - dy * 0.42) * amp * headScale;
    const rollKick = dx * 1.35 * amp * headScale;
    this.body.hit(dx, dy, dz, sev);
    const rackSign = Math.abs(dx) > 0.12 ? Math.sign(dx) : (dz !== 0 ? -Math.sign(dz) : 1);
    const rackImpulse = rackSign * (0.55 + 0.45 * Math.abs(dx)) * 4.4 * amp;

    this.latVel = clamp(this.latVel + latKick, -0.62, 0.62);
    this.lonVel = clamp(this.lonVel + lonKick, -0.68, 0.68);
    this.heaveVel = clamp(this.heaveVel + heaveKick, -0.52, 0.52);
    this.pitchShockVel = clamp(this.pitchShockVel + pitchKick, -2.2, 2.2);
    this.rollShockVel = clamp(this.rollShockVel + rollKick, -2.0, 2.0);
    this.rackKickVel = clamp(this.rackKickVel + rackImpulse, -5.5, 5.5);
  }

  /** Zero-allocation Lights-Out standing launch squat & snap-release FOV kick (quality ~ 0..1.5). */
  triggerLaunch(quality = 1) {
    const q = clamp(finite(quality, 1), 0, 1.5);
    if (q <= 0.001) return;
    this.pitchShockVel = clamp(this.pitchShockVel + 0.16 * q, -2.2, 2.2);
    this.shiftZVel = clamp(this.shiftZVel - 0.55 * q, -1.6, 1.6);
    this.shiftFovKick = clamp(this.shiftFovKick + 3.8 * q, -4.5, 5.8);
  }

  /** How heavily the wheels that touch it lie on the road: 1 for the car's weight and the air's load, less over a crest. Old recordings do not know it. */
  _carried(loads, speed) {
    let sum = 0, on = 0;
    for (let i = 0; i < 4; i++) if (loads?.[i] > 0) { sum += loads[i]; on++; }
    return on ? sum * 4 / on / (CAR_WEIGHT + AIR * speed * speed) : 1;
  }

  /**
   * The knocks of a kerb in the seat, from the side whose wheels are on it (`kerbs`: the kind under each wheel, FR, FL, RR, RL):
   * one as the car gets onto it, then smaller ones in the beat that wheel and pad play for that kind. From the place and the
   * beat, not from the jolts of the springs: those come as often from a bump, from the other side when a wheel drops off, and
   * more often the more pictures a second there are.
   */
  _kerbs(kerbs, contacts, speed, moving, dt) {
    const on = (i) => (contacts & (1 << i) ? kerbs[i] : 0);
    const left = Math.max(on(1), on(3)), right = Math.max(on(0), on(2)), kind = Math.max(left, right);
    this.kerbOff += dt;
    if (!kind) { if (this.kerbOff > 0.15) this.kerbSide = null; return; }
    this.kerbOff = 0;
    const side = Math.sign(left - right), first = side !== this.kerbSide, beat = Math.floor(this.kerbBeats);
    this.kerbBeats = first ? 0 : (this.kerbBeats + dt * kerbBeat(kind, speed)) % 1000;
    this.kerbSide = side;
    if (first || Math.floor(this.kerbBeats) !== beat) this.body.kerb(side, KERB_KNOCK[kind] * (first ? 1 : 0.6) * moving, first);
  }

  /** Advance one render frame.
   *  - horizonLock: 0..1 (0 = rigid chassis-locked action camera, 0.65 = default, 1.0 = full horizon stabilization)
   *  - headMotion:  0..1 (0 = rigid helmet, 0.65 = default, 1.0 = vivid physical shocks)
   *  - stableView:  boolean (when true, suppresses G-sway & look-to-apex while retaining gentle kerb/shift feel)
   *  - flatSpotSev: optional 4-element array [FR, FL, RR, RL] (0..1) or scalar tire lockup flat-spot severity
   *  - wheelSpin:   optional 4-element array [FR, FL, RR, RL] (rad) or scalar wheel spin angle for 1x/rev thump sync
   *  - lean:        how far the car (`quat`, as drawn) leans against the road, rad, right side down: the rest of its roll is the road's
   *  - gazeCurv:    the same further ahead, where the driver's eyes are (gazeFrom, gazeTo in onboard-motion.js)
   *  - kerbs:       kind of kerb under each wheel (road-things.js, kerbBelow), null = not known
   *  - apexCurv:    optional signed upcoming track curvature (rad/m, +left / -right, i.e. -kappa from smoothedCurvature)
   */
  step({
    dtSec = 1 / 60,
    quat,
    lean = 0,
    wheels = null,
    wheelState = null,
    tireLoads = null,
    partFlags = 0,
    brake = 0,
    wet = false,
    speed = 0,
    latG = 0,
    lonG = 0,
    steer = 0,
    gear = 1,
    rpm = 0,
    draftLevel = 0,
    velSlip = 0,
    rackNm = 0,
    offTrack = false,
    idle = false,
    horizonLock = 0.65,
    headMotion = 0.65,
    stableView = false,
    subtickShock = 0,
    scrapeIntensity = 0,
    wheelDamage = 0,
    engineDamage = 0,
    flatSpotSev = null,
    wheelSpin = null,
    apexCurv = 0,
    gazeCurv = apexCurv,
    kerbs = null,
    tired = 0,
    strapped = true,
  } = {}) {
    const dt = clamp(finite(dtSec, 1 / 60), 0.001, 0.05);
    const motion = clamp(finite(headMotion, 0.65), 0, 1);
    this._headScale = stableView ? Math.min(motion, 0.12) : motion;
    // Stable view keeps crisp, subtle kerb/shift/suspension texture (~52%) without G-sway or apex panning
    const shockGain = idle ? 0 : motion * (stableView ? 0.52 : 1.0);
    const gGain = idle || stableView ? 0 : motion;

    const wasPitch = this.attitude.pitch, wasRoll = this.attitude.roll;
    const att = quat ? extractChassisAttitude(quat, this.attitude) : (this.attitude.pitch = 0, this.attitude.roll = 0, this.attitude);
    // A car that is thrown about (30 to 80 degrees a second) takes the view some of the way with it: round a horizon held quite
    // still the whole cockpit would whirl through the picture
    const turned = Math.abs(att.roll - wasRoll), thrown = idle || !this.initialized ? 0
      : clamp(((Math.abs(att.pitch - wasPitch) + Math.min(turned, 2 * Math.PI - turned)) * DEG / dt - 30) / 50, 0, 1);
    this.tumble += (thrown - this.tumble) * (1 - Math.exp(-(thrown > this.tumble ? 10 : 1.5) * dt));
    const hLock = clamp(finite(horizonLock, 0.65), 0, 1) * (1 - 0.3 * this.tumble);
    if (!this.initialized || idle) {
      this.gradePitch = att.pitch;
      this.gradeRoll = att.roll;
      if (wheels && wheels.length === 4) {
        for (let i = 0; i < 4; i++) this.prevComp[i] = finite(wheels[i]?.compression);
      }
      this.prevGear = gear;
      this.prevRackNm = finite(rackNm);
      this.initialized = true;
    }

    // Track sustained circuit elevation grade (tau = 0.42 s) and banking (tau = 0.85 s)
    // so climbing/descending hills stays naturally framed while brake dive, throttle squat,
    // crests, and kerb strikes visibly move the chassis underneath the driver's eyes!
    const pitchFollow = 1 - Math.exp(-dt / 0.42);
    const rollFollow = 1 - Math.exp(-dt / 0.85);
    this.gradePitch += (att.pitch - this.gradePitch) * pitchFollow;
    this.gradeRoll += (att.roll - this.gradeRoll) * rollFollow;

    // Horizon stabilization counter-rotation for pitch:
    //   • Counter-rotates transient chassis pitch relative to sustained track grade
    //     (brake dive, throttle squat, kerb/bump pitch) plus a gentle gravity anchor so
    //     steep crests convey elevation while the car nose moves cleanly beneath your gaze.
    //   • Roll horizon lock is applied geometrically via camera.up lerp(chassisUp, worldUp, hLock)
    //     in car.js, so rollOffset carries purely dynamic neck roll shock & G-lean.
    const pitchTransient = att.pitch - this.gradePitch;
    const pitchGravityBias = att.pitch * 0.22;
    const horizonPitch = -hLock * clamp(pitchTransient + pitchGravityBias, -0.14, 0.14);

    // 4-corner suspension velocity impulses (drive real kerb/bump heave, roll, and pitch)
    let heaveImp = 0;
    let rollImp = 0;
    let pitchImp = 0;
    let rackBump = 0;
    let frontSlipAbs = 0;
    let rearSlipAvg = 0;
    let frontLockEnv = 0;
    let rearLockEnv = 0;
    const spd = Math.max(0, finite(speed));
    const moving = clamp((spd - 1.5) / 10, 0, 1);
    const contacts = roadContactMask(wheels, tireLoads, partFlags);
    this.out.lockBuzzEnv = 0;
    this.kerbBuzzEnv *= Math.exp(-14 * dt);
    if (!idle && wheels && wheels.length === 4) {
      // Always follow droop so the next landing uses the true travel. Only
      // supported wheels feed chassis impulses, slip and lock in either view.
      const dc = this._compDelta;
      let frontSlip = 0, minFront = 0, minRear = 0;
      for (let i = 0; i < 4; i++) {
        const w = wheels[i], comp = finite(w?.compression);
        const loaded = contacts & (1 << i);
        dc[i] = loaded ? comp - this.prevComp[i] : 0;
        this.prevComp[i] = comp;
        if (!loaded) continue;
        if (i < 2) frontSlip += 0.5 * finite(w?.slipAngle);
        else rearSlipAvg += 0.5 * finite(w?.slipAngle);
        // Old recordings without loads used spring compression as a lock guard.
        if (!Number.isFinite(tireLoads?.[i]) && !Number.isFinite(w?.load)
            && w?.compression !== undefined && comp <= 0.008) continue;
        const slip = travelSlip(wheelState, w);
        if (i < 2) minFront = Math.min(minFront, slip);
        else minRear = Math.min(minRear, slip);
      }
      frontSlipAbs = Math.abs(frontSlip);
      if (brake > 0 && spd * 3.6 >= 10 && Math.min(minFront, minRear) <= (wet ? -0.35 : -0.45)) {
        this.out.lockBuzzEnv = 1;
      }
      if (spd > 5) {
        frontLockEnv = clamp((-minFront - 0.14) / 0.36, 0, 1);
        rearLockEnv = clamp((-minRear - 0.16) / 0.36, 0, 1);
      }

      const invDt = 1 / Math.max(dt, 0.008);
      const v0 = clamp(dc[0] * invDt, -2.2, 2.2);
      const v1 = clamp(dc[1] * invDt, -2.2, 2.2);
      const v2 = clamp(dc[2] * invDt, -2.2, 2.2);
      const v3 = clamp(dc[3] * invDt, -2.2, 2.2);
      let sum = 0; // over a fixed 16 ms, so that it does not depend on the number of pictures a second
      for (let i = 0; i < 4; i++) sum += Math.abs(this._springs[i] += (clamp(dc[i] / dt, -2.2, 2.2) - this._springs[i]) * (1 - Math.exp(-dt / 0.016)));
      const work = clamp((sum - 0.05) / 1.2, 0, 1);
      this.rough += (work - this.rough) * (1 - Math.exp(-(work > this.rough ? 12 : 3) * dt));

      // Asymmetric single-side compression spike excites crisp 0.42 m sawtooth kerb buzz
      const asymFront = v1 - v0;
      const asymRear = v3 - v2;
      const asymPeak = Math.max(Math.abs(asymFront), Math.abs(asymRear));
      if (asymPeak > 0.24 && moving > 0.15) {
        const hitEnv = clamp((asymPeak - 0.24) / 0.95, 0, 1);
        if (hitEnv >= this.kerbBuzzEnv) {
          this.kerbBuzzEnv = hitEnv;
          this.kerbBuzzSide = Math.sign(Math.abs(asymFront) >= Math.abs(asymRear) ? asymFront : asymRear) || 1;
        }
      }

      // Speed-sensitive suspension micro-texture deadzone: 0.034 m/s at low speed
      // so idle/pit-lane stays dead calm, tightening smoothly to 0.014 m/s above
      // 25 m/s so laser-scanned road undulations, expansion joints, and braking-zone
      // washboard transmit taut formula-car stiffness purely from live physics compression.
      const dz = 0.034 - 0.020 * clamp((spd - 8) / 17, 0, 1);
      const tarmacGain = 1 + 0.22 * clamp((spd - 22) / 38, 0, 1);
      const d0 = applyDeadzone(v0, dz);
      const d1 = applyDeadzone(v1, dz);
      const d2 = applyDeadzone(v2, dz);
      const d3 = applyDeadzone(v3, dz);

      // Symmetric-axle seam & braking-washboard impulse extractor: cleanly accents
      // transverse expansion joints (-4.5 mm) and threshold-braking washboard ripples
      // without destabilizing horizon lock.
      const frontAvg = 0.5 * (v0 + v1);
      const rearAvg = 0.5 * (v2 + v3);
      const frontSym = Math.abs(frontAvg) - 0.35 * Math.abs(asymFront);
      const rearSym = Math.abs(rearAvg) - 0.35 * Math.abs(asymRear);
      const seamKickF = (moving > 0.15 && frontSym > 0.14)
        ? Math.sign(frontAvg) * clamp((frontSym - 0.14) * 0.42, 0, 0.36)
        : 0;
      const seamKickR = (moving > 0.15 && rearSym > 0.14)
        ? Math.sign(rearAvg) * clamp((rearSym - 0.14) * 0.34, 0, 0.28)
        : 0;

      heaveImp = (-(d0 + d1 + d2 + d3) * 0.25 - (seamKickF + seamKickR) * 0.28) * tarmacGain;
      rollImp = ((d1 + d3) - (d0 + d2)) * 0.52;
      pitchImp = (((d0 + d1) - (d2 + d3)) * 0.5 + (seamKickF - seamKickR) * 0.42) * tarmacGain;
      // Direct suspension-coupled visual steering-column kick from front asymmetric bumps & seams
      rackBump = clamp(((d1 - d0) * 0.022 + seamKickF * 0.018) * moving * (0.4 + 0.6 * motion), -0.065, 0.065);
    }

    // Optional 400 Hz accumulated peak corner compression velocity & bumpstop hit:
    // preserves sharp kerb/bottom-out impulses that happen between 60 Hz display frames.
    if (!idle && subtickShock) {
      let subMaxVel = 0;
      let subBumpstop = 0;
      let subAsym = 0;
      if (typeof subtickShock === "number") {
        subMaxVel = Math.max(0, finite(subtickShock));
        if (subMaxVel > 1.8) subBumpstop = clamp((subMaxVel - 1.8) / 1.4, 0, 1);
      } else if (typeof subtickShock === "object") {
        subMaxVel = Math.max(0, finite(subtickShock.maxVel));
        subBumpstop = clamp(finite(subtickShock.bumpstop), 0, 1);
        subAsym = clamp(finite(subtickShock.asymVel), -2.5, 2.5);
      }
      if (moving > 0.15) {
        if (subMaxVel > 0.24) {
          const extraVel = Math.max(0, Math.min(2.2, subMaxVel) - Math.abs(heaveImp));
          if (extraVel > 0.05) heaveImp -= extraVel * 0.42;
        }
        if (Math.abs(subAsym) > 0.24) {
          const hitEnv = clamp((Math.abs(subAsym) - 0.24) / 0.95, 0, 1);
          if (hitEnv >= this.kerbBuzzEnv) {
            this.kerbBuzzEnv = hitEnv;
            this.kerbBuzzSide = Math.sign(subAsym) || 1;
          }
          rackBump = clamp(rackBump + subAsym * 0.016 * moving * (0.4 + 0.6 * motion), -0.065, 0.065);
        }
        if (subBumpstop > 0.02) {
          heaveImp -= subBumpstop * 0.85 * moving;
          pitchImp -= subBumpstop * 0.30 * moving;
          rackBump = clamp(rackBump + (this.kerbBuzzSide || 1) * subBumpstop * 0.024 * (0.4 + 0.6 * motion), -0.065, 0.065);
        }
      }
    }

    // Decay transient shift/launch FOV kick cleanly before applying any new shift impulse
    this.shiftFovKick *= Math.exp(-11.5 * dt);
    if (Math.abs(this.shiftFovKick) < 1e-4) this.shiftFovKick = 0;

    const gearWay = this.prevGear >= 1 && gear >= 1 ? Math.sign(gear - this.prevGear) : 0;
    // Sequential dogbox shift impulse (crisp mechanical longitudinal surge + torque-cut pitch kick + driveline thud)
    if (!idle && gear != null && this.prevGear != null && gear !== this.prevGear && moving > 0.2) {
      const shiftEnergy = 0.82 + 0.32 * clamp(spd / 55, 0, 1);
      if (gear > this.prevGear && this.prevGear >= 1) {
        // Upshift: dogbox engagement snaps driver back into the carbon seat with subtle chin lift
        this.shiftZVel -= 0.44 * shockGain * shiftEnergy;
        this.pitchShockVel += 0.24 * shockGain * shiftEnergy;
        this.heaveVel -= 0.045 * shockGain * shiftEnergy;
        this.shiftFovKick = clamp(this.shiftFovKick + 1.65 * shockGain * shiftEnergy, -4.5, 5.8);
      } else if (gear > 0 && gear < this.prevGear) {
        // Downshift: rev-match + engine-braking drag pitches driver forward
        this.shiftZVel += 0.32 * shockGain * shiftEnergy;
        this.pitchShockVel -= 0.24 * shockGain * shiftEnergy;
        this.heaveVel -= 0.032 * shockGain * shiftEnergy;
        this.shiftFovKick = clamp(this.shiftFovKick - 1.10 * shockGain * shiftEnergy, -4.5, 5.8);
      }
    }
    this.prevGear = gear;

    // Off-track gravel/grass high-frequency chatter (speed-scaled deterministic phase)
    let gravelJolt = 0;
    if (!idle && contacts && offTrack && moving > 0.1) {
      this.gravelPhase = (this.gravelPhase + dt * (40 + spd * 2.2)) % (Math.PI * 2);
      gravelJolt = Math.sin(this.gravelPhase) * 0.16 * moving * shockGain;
    }

    // High-speed aero micro-buffet (> 210 km/h = 58.33 m/s): open-cockpit vortex helmet turbulence
    // Sub-Nyquist vortex-shedding spectrum (~9.5–15 Hz) -> crisp ~1.5 mm tactile pressure at 280+ km/h
    let aeroHeave = 0;
    let aeroRoll = 0;
    let aeroPitch = 0;
    let aeroRack = 0;
    const aeroEnv = clamp((spd - 58.33) / 28.0, 0, 1);
    if (!idle && aeroEnv > 0 && (shockGain > 0 || motion > 0)) {
      this.aeroPhase = (this.aeroPhase + dt * (32 + spd * 0.35)) % (Math.PI * 200);
      const p = this.aeroPhase;
      const wA = Math.sin(p) + 0.50 * Math.sin(p * 1.618 + 1.1);
      const wB = Math.cos(p * 1.37 + 0.4) + 0.42 * Math.sin(p * 2.05);
      const aeroSq = aeroEnv * aeroEnv;
      aeroHeave = wA * 0.46 * aeroSq;
      aeroRoll = wB * 0.28 * aeroSq;
      aeroPitch = wA * 0.22 * aeroSq;
      aeroRack = wB * 0.032 * aeroSq * (0.4 + 0.6 * motion);
    }

    // Slipstream / dirty-air turbulent wake helmet buffet (when tucked behind an AI car, draftLevel 0..1)
    let draftHeave = 0;
    let draftRoll = 0;
    let draftPitch = 0;
    let draftRack = 0;
    const draftAmt = clamp(finite(draftLevel), 0, 1);
    const draftSpdGate = clamp((spd - 18.0) / 28.0, 0, 1);
    if (!idle && draftAmt > 0.01 && draftSpdGate > 0 && (shockGain > 0 || motion > 0)) {
      this.draftPhase = (this.draftPhase + dt * (26 + spd * 0.44)) % (Math.PI * 200);
      const dp = this.draftPhase;
      const wakeA = Math.sin(dp) + 0.58 * Math.sin(dp * 1.47 + 0.9) + 0.32 * Math.cos(dp * 2.23);
      const wakeB = Math.cos(dp * 1.19 + 0.6) + 0.48 * Math.sin(dp * 1.83 - 0.5);
      const dEnv = draftAmt * draftSpdGate;
      draftHeave = wakeA * 0.36 * dEnv;
      draftRoll = wakeB * 0.32 * dEnv;
      draftPitch = wakeA * 0.20 * dEnv;
      draftRack = wakeB * 0.036 * dEnv * (0.4 + 0.6 * motion);
    }

    // Engine-order RPM harmonic micro-vibration (900..7500 RPM):
    //   • 2nd-order carbon-tub idle tremor (900..1800 RPM)
    //   • High-RPM drivetrain buzz resonance (5200..7500 RPM)
    // Strictly zero when idle/paused/frozen or headMotion === 0.
    let engHeave = 0;
    let engRoll = 0;
    let engPitch = 0;
    let engRack = 0;
    const rpmVal = Math.max(0, finite(rpm));
    if (!idle && rpmVal > 400 && shockGain > 0) {
      const rpmNorm = clamp((rpmVal - 900) / 6600, 0, 1);
      // Sub-Nyquist folded harmonic frequency (14..24 Hz at 60 FPS -> crisp tactile engine texture)
      const engFreq = 86 + rpmNorm * 62;
      this.enginePhase = (this.enginePhase + dt * engFreq) % (Math.PI * 200);
      const ep = this.enginePhase;
      const idleEnv = clamp((rpmVal - 400) / 450, 0, 1) * clamp(1 - (rpmVal - 950) / 1450, 0, 1);
      const hiEnv = clamp((rpmVal - 5000) / 2500, 0, 1);
      const midEnv = 0.14 * (1 - idleEnv) * (1 - hiEnv);
      const engAmp = idleEnv * 0.15 + midEnv * 0.06 + hiEnv * hiEnv * 0.20;
      const wave2nd = Math.sin(ep) + 0.35 * Math.sin(ep * 1.5 + 0.7);
      const waveLat = Math.cos(ep * 0.75 + 0.4);
      engHeave = wave2nd * engAmp;
      engPitch = wave2nd * engAmp * 0.42;
      engRoll = waveLat * (idleEnv * 0.12 + hiEnv * hiEnv * 0.10);
      engRack = waveLat * (idleEnv * 0.012 + hiEnv * hiEnv * 0.018) * (0.4 + 0.6 * motion);
    }

    // Crisp kerb-sawtooth & brake-lockup high-frequency steering-wheel/chassis buzz (~14–21 Hz, sub-Nyquist at 60 FPS)
    let buzzHeave = 0;
    let buzzRoll = 0;
    let buzzPitch = 0;
    let buzzRack = 0;
    const lockPeak = Math.max(frontLockEnv, rearLockEnv * 0.72);
    if (!idle && (this.kerbBuzzEnv > 0.02 || lockPeak > 0.02) && (shockGain > 0 || motion > 0)) {
      const buzzFreq = 74 + clamp(spd, 0, 75) * 0.68;
      this.buzzPhase = (this.buzzPhase + dt * buzzFreq) % (Math.PI * 200);
      const bp = this.buzzPhase;
      // Asymmetric sawtooth buzz harmonic matching 0.42 m kerb teeth
      const saw = Math.sin(bp) - 0.34 * Math.sin(bp * 2.0 + 0.3);
      const rimGain = 0.4 + 0.6 * motion;
      if (this.kerbBuzzEnv > 0.02) {
        const kb = this.kerbBuzzEnv * moving;
        buzzHeave += saw * 0.34 * kb;
        buzzRoll += saw * 0.26 * kb * this.kerbBuzzSide;
        buzzRack += saw * 0.105 * kb * this.kerbBuzzSide * rimGain;
      }
      if (lockPeak > 0.02) {
        const lk = lockPeak * moving;
        buzzHeave += saw * 0.26 * lk;
        buzzPitch += Math.cos(bp * 1.25) * 0.18 * lk;
        buzzRack += Math.sin(bp * 1.2) * 0.115 * frontLockEnv * moving * rimGain;
      }
    }

    // Floor-plank / chassis scrape chatter, punctured/bent-wheel cyclic rotation throb,
    // and engine-misfire carbon-tub shudder (all strictly zero when omitted or idle).
    let dmgHeave = 0;
    let dmgRoll = 0;
    let dmgPitch = 0;
    let dmgRack = 0;
    const scrapeAmt = clamp(finite(scrapeIntensity), 0, 1);
    if (!idle && scrapeAmt > 0.01 && (shockGain > 0 || motion > 0)) {
      this.scrapePhase = (this.scrapePhase + dt * (112 + clamp(spd, 0, 85) * 0.65)) % (Math.PI * 200);
      const sp = this.scrapePhase;
      const sWave = Math.sin(sp) + 0.52 * Math.sin(sp * 1.73 + 0.8) - 0.31 * Math.cos(sp * 2.31);
      const sLatWave = Math.cos(sp * 1.41 + 0.5);
      const sEnv = scrapeAmt * (0.35 + 0.65 * moving);
      dmgHeave += sWave * 0.38 * sEnv;
      dmgRoll += sLatWave * 0.24 * sEnv;
      dmgPitch += sWave * 0.20 * sEnv;
      dmgRack += sLatWave * 0.095 * sEnv * (0.4 + 0.6 * motion);
    }
    let wDmgMax = 0;
    let wDmgAsym = 0;
    let damagedCorner = -1;
    if (contacts && wheelDamage) {
      if (typeof wheelDamage === "number") {
        wDmgMax = clamp(finite(wheelDamage), 0, 1);
      } else if (wheelDamage.length >= 4) {
        const d0 = contacts & 1 ? clamp(finite(wheelDamage[0]), 0, 1) : 0;
        const d1 = contacts & 2 ? clamp(finite(wheelDamage[1]), 0, 1) : 0;
        const d2 = contacts & 4 ? clamp(finite(wheelDamage[2]), 0, 1) : 0;
        const d3 = contacts & 8 ? clamp(finite(wheelDamage[3]), 0, 1) : 0;
        wDmgMax = Math.max(d0, d1, d2, d3);
        damagedCorner = wDmgMax === d0 ? 0 : wDmgMax === d1 ? 1 : wDmgMax === d2 ? 2 : 3;
        wDmgAsym = clamp((d1 + d3) - (d0 + d2), -1, 1);
      }
    }
    if (!idle && wDmgMax > 0.02 && moving > 0.05 && (shockGain > 0 || motion > 0)) {
      // Follow the most damaged rolling corner. Scalar callers lack wheel angles.
      const angle = wheelSpin?.[damagedCorner];
      this.wheelDmgPhase = Number.isFinite(angle) ? angle
        : (this.wheelDmgPhase + dt * Math.min(138, spd / .33)) % (Math.PI * 200);
      const wp = this.wheelDmgPhase;
      const throb = Math.sin(wp) + 0.42 * Math.sin(wp * 2.0 + 0.6);
      const wEnv = wDmgMax * moving;
      dmgHeave += throb * 0.44 * wEnv;
      dmgRoll += throb * (0.18 + 0.24 * Math.abs(wDmgAsym)) * (wDmgAsym !== 0 ? Math.sign(wDmgAsym) : 1) * wEnv;
      dmgRack += Math.sin(wp + 0.4) * 0.105 * wEnv * (0.4 + 0.6 * motion);
    }
    const engDmg = clamp(finite(engineDamage), 0, 1);
    if (!idle && engDmg > 0.02 && rpmVal > 300 && shockGain > 0) {
      const misFreq = 38 + clamp((rpmVal - 800) / 6500, 0, 1) * 58;
      this.misfirePhase = (this.misfirePhase + dt * misFreq) % (Math.PI * 200);
      const mp = this.misfirePhase;
      // Lumpy irregular cylinder-cut beat
      const gate = Math.max(0, Math.sin(mp * 0.37 + 1.2));
      const misWave = Math.sin(mp) * (0.35 + 0.65 * gate);
      dmgHeave += misWave * 0.32 * engDmg;
      dmgPitch += misWave * 0.28 * engDmg;
      dmgRoll += Math.cos(mp * 0.71) * 0.16 * engDmg;
      dmgRack += Math.sin(mp * 0.89) * 0.032 * engDmg * (0.4 + 0.6 * motion);
    }

    // Tire lockup flat-spot once-per-revolution vertical thump & subtle steering-rim kick (0 when omitted/idle)
    if (!idle && flatSpotSev && moving > 0.05 && (shockGain > 0 || motion > 0)) {
      const wheelOmega = Math.min(138, spd / 0.33);
      this.flatSpotPhase = (this.flatSpotPhase + dt * wheelOmega) % (Math.PI * 200);
      const isArrSev = typeof flatSpotSev === "object" && flatSpotSev.length >= 4;
      const isArrSpin = wheelSpin != null && typeof wheelSpin === "object" && wheelSpin.length >= 4;
      const scalarSpin = (typeof wheelSpin === "number" && Number.isFinite(wheelSpin)) ? wheelSpin : null;
      const rimGain = 0.4 + 0.6 * motion;
      let fsHeave = 0;
      let fsRoll = 0;
      let fsPitch = 0;
      let fsRack = 0;
      for (let i = 0; i < 4; i++) {
        if (!(contacts & (1 << i))) continue;
        const sev = isArrSev
          ? clamp(finite(flatSpotSev[i]), 0, 1)
          : (typeof flatSpotSev === "number" ? clamp(finite(flatSpotSev), 0, 1) : 0);
        if (sev <= 0.01) continue;
        const ang = isArrSpin
          ? finite(wheelSpin[i])
          : (scalarSpin !== null ? scalarSpin + i * 1.15 : this.flatSpotPhase + i * 1.15);
        // Sharp once-per-revolution flat-spot road-contact strike (cos^6 peak at contact patch)
        const pulse = contactPulse(ang) * .82;
        const sideSign = (i & 1) ? 1 : -1; // 0=FR (-1), 1=FL (+1), 2=RR (-1), 3=RL (+1)
        const isFront = i < 2;
        const wAmp = sev * moving;
        fsHeave += -pulse * (isFront ? 0.24 : 0.20) * wAmp;
        fsRoll += pulse * sideSign * 0.14 * wAmp;
        fsPitch += pulse * (isFront ? 0.14 : -0.10) * wAmp;
        if (isFront) fsRack += pulse * sideSign * 0.088 * wAmp * rimGain;
      }
      dmgHeave += fsHeave;
      dmgRoll += fsRoll;
      dmgPitch += fsPitch;
      dmgRack += fsRack;
    }

    // 2nd-order critically/near-critically damped spring-mass neck integration
    // Substep if dt > 1/60 to guarantee unconditional stability on low-FPS frames
    const steps = dt > 0.022 ? 2 : 1;
    const h = dt / steps;
    const sLat = clamp(finite(latG), -3.5, 3.5);
    const hLat = headLoad(sLat);
    const hLon = headLoad(clamp(finite(lonG), -4, 4));
    const targetLat = -hLat * 0.0065 * gGain;
    const targetLon = -hLon * 0.0145 * gGain;

    // Rack-torque high-pass delta -> tiny visual steering-rim kick (kerb teeth & bumps)
    // plus front-grip understeer unloading cue when pneumatic trail drops sharply past 0.15 rad.
    const rNm = finite(rackNm);
    const prevNm = this.prevRackNm;
    const invRackDt = 1 / Math.max(dt, 0.008);
    const dRack = clamp((rNm - prevNm) * invRackDt, -320, 320);
    this.prevRackNm = rNm;
    let understeerRelease = 0;
    if (!idle && frontSlipAbs > 0.15) {
      const rackDropRate = Math.max(0, (Math.abs(prevNm) - Math.abs(rNm)) * invRackDt);
      if (rackDropRate > 12) {
        const understeerEnv = clamp((frontSlipAbs - 0.15) / 0.10, 0, 1);
        const unloadSign = prevNm !== 0 ? -Math.sign(prevNm) : Math.sign(dRack);
        understeerRelease = unloadSign * clamp(rackDropRate * 0.0011 * understeerEnv * moving * (0.4 + 0.6 * motion), 0, 0.14);
      }
    }
    const rackDrive = idle ? 0 : clamp(dRack * 0.00055 * moving * (0.4 + 0.6 * motion) + understeerRelease + buzzRack + aeroRack + draftRack + engRack + dmgRack + rackBump, -0.20, 0.20);

    for (let s = 0; s < steps; s++) {
      // Vertical heave (wn = 26 rad/s, zeta = 0.72 -> taut formula-car seat & HANS feel)
      const aHeave = -676 * this.heave - 37.4 * this.heaveVel + (heaveImp * 0.65 + gravelJolt + aeroHeave + draftHeave + engHeave + buzzHeave + dmgHeave) * shockGain * 22;
      this.heaveVel += aHeave * h;
      this.heave = clamp(this.heave + this.heaveVel * h, -0.016, 0.016);

      // Roll micro-shock (wn = 22 rad/s, zeta = 0.78)
      const aRoll = -484 * this.rollShock - 34.3 * this.rollShockVel + (rollImp + aeroRoll + draftRoll + engRoll + buzzRoll + dmgRoll) * shockGain * 7.8;
      this.rollShockVel += aRoll * h;
      this.rollShock = clamp(this.rollShock + this.rollShockVel * h, -0.11, 0.11);

      // Pitch micro-shock (wn = 20 rad/s, zeta = 0.80)
      const aPitch = -400 * this.pitchShock - 32.0 * this.pitchShockVel - (pitchImp + aeroPitch + draftPitch + engPitch + buzzPitch + dmgPitch) * shockGain * 5.6;
      this.pitchShockVel += aPitch * h;
      this.pitchShock = clamp(this.pitchShock + this.pitchShockVel * h, -0.14, 0.14);

      // Gear-shift longitudinal impulse (wn = 26 rad/s, zeta = 0.68 -> crisp mechanical snap)
      const aShift = -676 * this.shiftZ - 35.4 * this.shiftZVel;
      this.shiftZVel += aShift * h;
      this.shiftZ = clamp(this.shiftZ + this.shiftZVel * h, -0.026, 0.026);

      // Sideways load: a body pressed into the seat gives way once and stays (wn = 7 rad/s, no overshoot). Along the car it is quicker.
      const aLat = 49 * (targetLat - this.latPos) - 14 * this.latVel;
      this.latVel += aLat * h;
      this.latPos = clamp(this.latPos + this.latVel * h, -0.030, 0.030);

      const aLon = 121 * (targetLon - this.lonPos) - 19.4 * this.lonVel;
      this.lonVel += aLon * h;
      this.lonPos = clamp(this.lonPos + this.lonVel * h, -0.034, 0.034);

      // Steering-column visual micro-kick (wn = 42 rad/s, zeta = 0.65 -> crisp kerb chatter on rim)
      const aKick = -1764 * this.rackKick - 54.6 * this.rackKickVel + rackDrive * 290;
      this.rackKickVel += aKick * h;
      this.rackKick = clamp(this.rackKick + this.rackKickVel * h, -0.042, 0.042);
    }

    // Smooth, responsive speed-gated Look-to-Apex (natural foveal turn anticipation, max ±6.0°)
    // Countersteer conflict guard (verified against chassis +X left / +Z forward / +Y yaw):
    //   In a LEFT corner (+latG) with tail stepping out RIGHT:
    //     • velocity points right of nose -> velSlip = atan2(vLat, vFwd) < 0
    //     • kernel rear slip_angle = atan2(-v_lat, denom) > 0
    //     • driver countersteers RIGHT -> steer < 0
    //   Therefore countersteer satisfies st * sLat < 0, st * vSlip > 0, and st * rearSlipAvg < 0!
    const st = clamp(finite(steer), -1, 1);
    const steerCue = Math.sign(st) * Math.pow(Math.abs(st), 0.90);
    const vSlip = clamp(finite(velSlip), -0.45, 0.45);
    const oppSteerLat = st * sLat < -0.06 ? clamp((-st * sLat - 0.06) / 0.45, 0, 1) : 0;
    const oppSteerVel = (Math.abs(vSlip) > 0.05 && st * vSlip > 0)
      ? clamp((Math.abs(vSlip) - 0.05) / 0.18, 0, 1)
      : 0;
    const oppSteerRear = (Math.abs(rearSlipAvg) > 0.09 && st * rearSlipAvg < 0)
      ? clamp((Math.abs(rearSlipAvg) - 0.09) / 0.20, 0, 1)
      : 0;
    const oppSteerSlip = Math.max(oppSteerVel, oppSteerRear);
    const counterBlend = clamp(Math.max(oppSteerLat, oppSteerSlip), 0, 1);
    const effSteerTerm = steerCue * 0.074 * (1 - 0.80 * counterBlend);
    const effLatTerm = clamp(sLat, -2.1, 2.1) * (0.019 + 0.022 * counterBlend);
    const slipExitCue = counterBlend > 0
      ? (vSlip !== 0 ? vSlip * 0.16 : -clamp(rearSlipAvg, -0.35, 0.35) * 0.14) * counterBlend
      : 0;
    // Predictive pre-turn-in Look-to-Apex (±3.5° = ±0.0611 rad) driven by upcoming signed curvature
    // (+left / -right); strictly suppressed during countersteer or stableView (gGain === 0).
    const rawApexCurv = finite(apexCurv, 0);
    const predictiveApex = (counterBlend <= 0 && Math.abs(rawApexCurv) > 1e-4)
      ? Math.tanh(rawApexCurv / 0.018) * 0.0611
      : 0;
    const apexTarget = gGain > 0
      ? clamp((effSteerTerm + effLatTerm + slipExitCue + predictiveApex) * moving * gGain, -0.148, 0.148)
      : 0;
    const turningIn = (apexTarget * this.lookYaw < 0) || Math.abs(apexTarget) > Math.abs(this.lookYaw);
    const apexRate = turningIn ? 10.5 : 7.2;
    this.lookYaw += (apexTarget - this.lookYaw) * (1 - Math.exp(-apexRate * dt));

    // What the driver himself perceives (seat-body.js). The gaze lies in the bend ahead and not on the hands; when the rear has
    // let go half of that stays: a view that followed the slide as well swung about when the tail came back
    const seat = this._seat;
    if (!idle && moving > 0.15) {
      if (kerbs) this._kerbs(kerbs, contacts, spd, moving, dt);
      // At speed the air holds the springs against their stops all the time: only a sudden one is a blow
      const stop = clamp(finite(subtickShock?.bumpstop), 0, 1), blow = Math.max(clamp(finite(scrapeIntensity), 0, 1), stop - this.stopHeld);
      this.stopHeld += (stop - this.stopHeld) * (1 - Math.exp(-4 * dt));
      if (blow > 0.2) this.body.strike(blow);
      if (gearWay) this.body.gear(gearWay);
    }
    seat.slide = clamp((Math.abs(rearSlipAvg) - 0.13) / 0.17, 0, 1) * moving;
    seat.dt = dt; seat.latG = latG; seat.lonG = lonG; seat.pitch = att.pitch; seat.roll = att.roll - lean;
    seat.gaze = gazeInto(wheelForBend(finite(gazeCurv)), spd) * (1 - 0.5 * seat.slide);
    seat.speed = spd; seat.tow = draftLevel; seat.carried = contacts ? this._carried(tireLoads, spd) : 0;
    const strip = kerbs && Math.max(kerbs[0], kerbs[1], kerbs[2], kerbs[3]) === 3; // a rumble strip hums
    seat.rough = strip ? Math.max(0.7, this.rough) : this.rough;
    seat.tired = tired; seat.strapped = strapped;
    seat.moving = moving; seat.strength = gGain / 0.65; seat.steady = clamp(finite(horizonLock, 0.65), 0, 1); seat.idle = idle;
    const eye = this.body.step(seat);

    // Clamp outputs tightly inside helmet visor clearance box
    this.out.headX = clamp(this.latPos, -0.028, 0.028);
    this.out.headY = clamp(this.heave, -0.014, 0.014);
    this.out.headZ = clamp(this.lonPos + this.shiftZ, -0.032, 0.032);
    // Three.js camera looks down -Z: rotateX(-) nods DOWN, rotateZ(-) rolls head RIGHT.
    const gPitchNod = clamp(hLon * 0.011 * gGain, -0.026, 0.026);
    const gRollLean = clamp(-hLat * 0.014 * gGain, -0.030, 0.030);
    this.out.pitchOffset = clamp(horizonPitch + this.pitchShock + gPitchNod, -0.18, 0.18);
    this.out.rollOffset = clamp(-this.rollShock + gRollLean, -0.12, 0.12);
    this.out.lookYaw = this.lookYaw;
    this.out.eyeX = eye.x / 1000; this.out.eyeY = eye.y / 1000; this.out.eyeZ = eye.z / 1000;
    this.out.eyePitch = eye.pitch / DEG; this.out.eyeYaw = eye.yaw / DEG; this.out.eyeBank = eye.bank; this.out.rimHum = eye.rim / 1000;
    // What the car leans on its springs tilts the horizon only in the raw seat: it tilts it against the load, the wrong way for a driver
    this.out.eyeRoll = eye.roll / DEG + lean * (1 - hLock) * clamp((hLock - 0.6) / 0.2, 0, 1);
    this.out.eyeSteady = hLock;
    this.out.rackKick = clamp(this.rackKick, -0.038, 0.038);
    this.out.gradeRoll = this.gradeRoll;
    this.out.shiftFovKick = this.shiftFovKick;
    this.out.kerbRollShock = this.rollShock;
    this.out.rearSlipAvg = rearSlipAvg;
    return this.out;
  }
}
