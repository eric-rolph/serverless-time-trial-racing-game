// Local AI races keep a separate RAM-only channel for cockpit, contact and
// pedal readings. Body slots still own the clock, including in incident clips.
// No changes to the shared race evidence or the ranked replay format.
import { RaceReplayRecorder } from "./replay.js";
import { CAR } from "./car-data.js";
import { driverPose, WheelFrames } from "./online-motion.js";

const TAU = Math.PI * 2;
const LOCK = CAR.steeringLockDeg * Math.PI / 180;
const WIDTH = 7 + 3 * (RaceReplayRecorder.MAX_CARS - 1);
const mix = (a, b, t) => a + (b - a) * t;

class LocalMotion {
  constructor(size) {
    this.wheels = new WheelFrames(1, size);
    this.frames = new Float32Array(size * WIDTH);
    this.cars = Array.from({ length: RaceReplayRecorder.MAX_CARS }, () => ({}));
    this.cars[0] = this.wheels.cars[0];
    this.cars[0].linVel = [0, 0, 0];
  }
  reset() {
    this.wheels.resetTurns();
    this.frames.fill(0);
  }
  capture(slot, state, sim, input, rim, rivals) {
    this.wheels.captureCar(slot, 0, state, sim);
    const data = this.frames;
    let o = slot * WIDTH;
    data[o++] = 1;
    data[o++] = input.throttle;
    data[o++] = input.brake;
    data[o++] = rim;
    for (let k = 0; k < 3; ++k) data[o++] = state.linVel[k];
    for (let i = 0; i < Math.min(rivals?.length ?? 0, this.cars.length - 1); ++i) {
      const c = rivals[i];
      data[o++] = c.throttle;
      data[o++] = c.brake;
      data[o++] = c.spinTurns ?? 0;
    }
  }
  copy(source, first, last, offset) {
    this.frames.set(source.frames.subarray(first * WIDTH, last * WIDTH), offset * WIDTH);
    this.wheels.copyFrames(source.wheels, first, last, offset);
  }
  sample({ from, to, alpha: t }, poses, count, seconds, recorder) {
    const data = this.frames, a = from * WIDTH, b = to * WIDTH;
    if (!data[a] || !data[b]) return null;
    const driver = this.wheels.sampleCar(0, from, to, t), p = poses[0];
    driverPose(driver, p.steer * 32767, mix(data[a+1], data[b+1], t),
      mix(data[a+2], data[b+2], t), driver.wingPosition, p.speed, p.rpm, p.gear, seconds);
    // Keep the range that was in use when the driver made the turn.
    driver.rimAngle = mix(data[a+3], data[b+3], t);
    for (let k = 0; k < 3; ++k) driver.linVel[k] = mix(data[a+4+k], data[b+4+k], t);
    for (let i = 1; i < count; ++i) {
      const o = 7 + 3 * (i - 1), c = this.cars[i], s = poses[i];
      c.throttle = mix(data[a+o], data[b+o], t);
      c.brake = mix(data[a+o+1], data[b+o+1], t);
      c.steerAngle = s.steer; // Local rivals already record radians.
      c.steer = Math.max(-1, Math.min(1, s.steer / LOCK));
      c.rimAngle = c.steerAngle * 2.4; // same rig as AI live
      c.lockup = s.flags & 4 ? 1 : 0;
      c.gear = s.gear;
      c.rpm = s.rpm;
      c.speed = s.speed;
      c.drs = Boolean(s.drs);
      c.cameraMode = "chase";
      c.timeSec = seconds;
      const extra = data[b+o+2] - data[a+o+2];
      c.spin = mix(recorder.spinAt(from, i), recorder.spinAt(to, i) + TAU * extra, t);
    }
    return this.cars;
  }
}

export class LocalRaceFrames extends RaceReplayRecorder {
  _interval = {};
  _detail = null;
  motion = null;

  reset() {
    super.reset();
    this._detail?.reset();
    this.motion = null;
  }
  stepWheels(state) {
    this._detail ??= new LocalMotion(this.maxFrames);
    this._detail.wheels.stepCar(0, state.wheels);
  }
  recordFrame(time, player, rivals, state, sim, input, rim) {
    if (!super.recordFrame(time, player, rivals)) return false;
    const slot = (this._writeIdx + this.maxFrames - 1) % this.maxFrames;
    if (state && sim && input) {
      this._detail ??= new LocalMotion(this.maxFrames);
      this._detail.capture(slot, state, sim, input, rim, rivals);
    } else if (this._detail) {
      this._detail.frames[slot * WIDTH] = 0;
    }
    return true;
  }
  copyMotion(source, first, last, offset) {
    if (!source._detail) return;
    this._detail ??= new LocalMotion(this.maxFrames);
    this._detail.copy(source._detail, first, last, offset);
  }
  sampleAt(seconds, poses, interval = null) {
    interval ??= this._interval;
    const count = super.sampleAt(seconds, poses, interval);
    this.motion = this._detail && count && !ArrayBuffer.isView(poses)
      ? this._detail.sample(interval, poses, count, seconds, this) : null;
    return count;
  }
}
