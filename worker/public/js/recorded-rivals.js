import { clamp, inside, side } from "./field-sound.js";
import { airCutoff, rivalGain, rivalVoiceOf } from "./rival-loops.js";
import { soundRpm } from "./sound-rpm.js";

// Measured steady firing orders in the cuts. Hand over between load bands
// with hysteresis, without restarting the engine at every frame or sort.
const RPM = { l_drive_a: 4680, l_full_a: 7140, l_over_a: 5200 };
const DRY = ["s_flyby_1", "s_flyby_2"], WET = ["s_passwet_1", "s_passwet_3"];
const clampLoad = r => Number.isFinite(r.throttle) ? clamp(r.throttle) : 0;

function engineCut(previous, rpm, load, brake) {
  if (load < (previous === "l_over_a" ? .29 : .17) || brake > .35) return "l_over_a";
  if (previous === "l_full_a" ? rpm > 5280 && load > .53 : rpm > 5850 && load > .67) return "l_full_a";
  return "l_drive_a";
}

// Track each source relative to the *moving microphone*. A car in formation
// has high road speed but near-zero relative speed. Do not synthesize a pass
// from a change of camera, a replay seek, an ID swap, or a Doppler value alone.
class NearbyCar {
  constructor() { this.id = null; }
  clear(t) {
    this.motor?.stop(t);
    this.pass?.stop(t);
    this.motor = this.pass = null;
    this.id = null;
    this.last = this.changed = this.passed = -10;
  }

  update(field, r, camera, t, wet) {
    if (this.id !== r.id) {
      this.clear(t);
      this.id = r.id;
      this.voice = rivalVoiceOf(r.id);
    }
    const ear = field.audio._pose, tv = camera === "tv";
    const x = r.x - ear.x, y = r.y - ear.y, z = r.z - ear.z;
    const dt = t - this.last, dist = r.dist;
    const doppler = Number.isFinite(r.doppler) ? clamp(r.doppler, .72, 1.32) : 1;
    const pan = tv && Number.isFinite(r.pan) ? clamp(r.pan, -.95, .95) : side(ear, r.x, r.y, r.z, dist);
    const load = clampLoad(r), rpm = r.rpm;
    const blocked = field.barriers?.blocked(ear, r);
    const mix = (tv ? 1.35 : inside(camera) ? .56 : 1) * (blocked ? .42 : 1) * (Number.isFinite(r.level) ? clamp(r.level) : 1);
    const speed = Number.isFinite(r.rate) ? clamp(r.rate, .2, 2.5) : 1;
    // Selection and fades use simulation values. The donor speeds are
    // already measured in real RPM, including when the previous cut is held.
    const heardRpm = soundRpm(rpm) * doppler * speed;
    const hz = airCutoff(dist) * (inside(camera) ? .46 : .94) * (blocked ? .22 : 1);
    const id = engineCut(this.motor?.id, rpm, load, r.brake);
    if (rpm < (this.motor ? 1750 : 1950)) {
      this.motor?.stop(t);
      this.motor = null;
    } else if (!this.motor || (id !== this.motor.id && t - this.changed > .16)) {
      const cut = field.banks.clip(id);
      if (cut) {
        this.motor?.stop(t);
        this.motor = field.play(cut, true, { loop: true, offset: cut.duration * this.voice.start,
          rate: heardRpm / RPM[id], highpass: 105 });
        this.changed = t;
      }
    }
    if (this.motor) {
      const rate = heardRpm / RPM[this.motor.id];
      this.blend = clamp((rpm - 1900) / 950);
      const gain = 1.48 * mix * rivalGain(dist) * (.39 + .61 * load) * this.blend;
      this.motor.place(t, gain, pan, hz, rate);
    }

    // The single-pass excerpts crest 360 ms into the cut. Enter part way
    // through it so the crest lands at the closest approach. The track
    // continues to steer its side, gain and tone through the receding tail.
    if (dt > .001 && dt < .14 && r.speed > 15 && t - this.passed > 1.3 && dist < 34) {
      const vx = (x - this.x) / dt, vy = (y - this.y) / dt, vz = (z - this.z) / dt;
      const v2 = vx * vx + vy * vy + vz * vz;
      if (v2 > (16 * speed) ** 2 && v2 < (160 * speed) ** 2 && doppler > 1.013) {
        const eta = -(x * vx + y * vy + z * vz) / v2;
        const gap2 = x * x + y * y + z * z - eta * eta * v2;
        if (eta > 0 && eta * speed <= .23 && gap2 < (tv ? 17 : 10) ** 2) {
          this.passed = t; // an empty cache misses this pass exactly once
          const cut = field.pick(wet > .35 ? WET : DRY);
          if (cut) {
            const rate = this.rate = clamp(.76 + Math.sqrt(v2) * .005 / speed, .84, 1.21) * speed;
            this.passLevel = wet > .35 ? 1.44 : 1.22;
            this.pass = field.play(cut, true, { offset: .36 - eta * rate, rate, highpass: wet > .35 ? 570 : 300 });
          }
        }
      }
    }
    if (this.pass?.on) {
      const gain = this.passLevel * mix * clamp((40 - dist) / 25) * Math.min(1, 12 / Math.max(1, dist)) * (.7 + .3 * load);
      // The take already contains the sweep. Add only a small correction.
      this.pass.place(t, gain, pan, hz, this.rate * (1 + .25 * (doppler - 1)), .018);
    }
    this.x = x; this.y = y; this.z = z; this.last = t;
  }
}

/** Keep two nearby cars by stable identity. The synthesizer carries the rest of the field. */
export class RecordedRivals {
  constructor() { this.cars = [new NearbyCar(), new NearbyCar()]; }
  clear(t) { for (const c of this.cars) c.clear(t); }

  // A cut changes the microphone, not the speed of the cars. Sample
  // from the new view before estimating motion. Keep the same motors
  // and the cooldown of any pass already heard.
  resetApproach() { for (const c of this.cars) c.last = -Infinity; }

  // Keep the generated ignition, shifts, tyre and air layers. Make room
  // in the engine band only once a decoded motor is actually playing.
  motorLevel(id) {
    const [a, b] = this.cars;
    const car = a.id === id ? a : b.id === id ? b : null;
    return car?.motor?.on ? 1 - .31 * car.blend : 1;
  }

  update(field, cars, camera, t, wet) {
    if (camera !== this.camera) {
      this.resetApproach();
      this.camera = camera;
    }
    const [a, b] = this.cars;
    let first, second, d1 = Infinity, d2 = Infinity;
    for (let i = 0; cars && i < cars.length; i++) {
      const r = cars[i];
      if (!r || r.id == null || r.id === first?.id || r.id === second?.id || r.safety || r.level === 0 || r.rpm < 500 ||
          !Number.isFinite(r.x + r.y + r.z + r.rpm + r.dist) || r.dist < 0 || r.dist > 80) continue;
      const rank = r.dist * (r.id === a.id || r.id === b.id ? .8 : 1);
      if (rank < d1) { second = first; d2 = d1; first = r; d1 = rank; }
      else if (rank < d2) { second = r; d2 = rank; }
    }
    if (field.compact || field.audio.quality > 0) second = null;
    if (first && (first.id === b.id || second?.id === a.id)) {
      const swap = first; first = second; second = swap;
    }
    if (first) a.update(field, first, camera, t, wet);
    else if (a.id !== null) a.clear(t);
    if (second) b.update(field, second, camera, t, wet);
    else if (b.id !== null) b.clear(t);
  }
}
