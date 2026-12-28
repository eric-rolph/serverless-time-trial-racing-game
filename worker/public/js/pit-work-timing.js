// Fraction of each wheel's own work, in FL, FR, RL, RR order. Body
// repairs extend the stop, not the individual tyre changes.
export const LOOSEN = .17, BACK_OFF = .29, REMOVE = .30, FIT = .70, TIGHTEN = .745, RELEASE = .885;


// Leave release clearance for the jack. A hold for traffic freezes the
// service clock and must never trigger another fitting or footfall.
export const DETACH = .25, SEAT = .85;
export function noseProgress(elapsed, duration) {
  return Math.min(1, elapsed / Math.max(.1, duration - .05));
}

// Camera motion, pulses and the pneumatic attack use the same two
// windows as the socket. The uplift at one side opposes the other.
export function wheelImpulse(p, seconds, index) {
  const start = p >= TIGHTEN ? TIGHTEN : LOOSEN;
  const time = (p - start) * seconds;
  if (time < 0 || time >= .21) return 0;
  return (index & 1 ? 1 : -1) * .007 * Math.sin(time * 34) * Math.exp(-time * 17);
}

export class WheelWork {
  constructor() {
    this.progress = new Float64Array(4);
    this.stepAt = { x: 0, y: 0, z: 0 };
    this.reset();
  }

  reset() {
    this.progress.fill(0);
    this.repaired = 0;
    this.raised = 0;
    this.nextStep = 0;
    this.lastCarrier = -1;
  }

  repair(s, audio, cockpit, position, missingNose = false, crew = null, frame = null) {
    if (s.state !== "servicing" || !(s.repairSec > 0)) return;
    const elapsed = s.serviceElapsed, duration = s.serviceDuration;
    if (!(elapsed > this.repaired && duration > 0)) return;
    const p = noseProgress(elapsed, duration);
    const from = this.repaired;
    this.repaired = elapsed;
    const crossed = mark => {
      const time = mark * (duration - .05);
      return from < time && elapsed >= time && elapsed - time < .095;
    };

    if (s.wingSwapActive) {
      const removal = !missingNose && !(crew?.wing?.on && crew.wing.missing);
      if (crossed(DETACH) && removal) audio.playRepair("detach", cockpit, position);
      if (crossed(SEAT)) audio.playRepair("seat", cockpit, position);

      // The four carriers have a shared path but independent strides.
      // Choose actual landings instead of a free-running footstep loop.
      if (crew?.wing?.on && crew.wing.side && p > DETACH && p < SEAT) {
        let flags = 0, landing = -1;
        for (let i = 0; i < (removal ? 8 : 4); i++) {
          const body = crew.people[15 + (i >> 1)], f = body.feet[i & 1];
          const bit = 1 << i;
          if (f.t > 0 && f.t < 1) {
            if (f.y - body.floor > .012 || (this.raised & bit)) flags |= bit;
          } else if ((this.raised & bit) && (i >> 1) !== this.lastCarrier) {
            landing = i;
          }
        }
        if (landing >= 0 && elapsed >= this.nextStep) {
          this.lastCarrier = landing >> 1;
          this.nextStep = elapsed + .32 + .08 * ((landing + 1) % 4);
          const f = crew.people[15 + this.lastCarrier].feet[landing & 1];
          // Feet are posed in the pit box, not relative to the car.
          const at = this.stepAt;
          at.x = frame ? frame.x + f.x * frame.c + f.z * frame.s : f.x;
          at.y = frame ? frame.y + f.y : f.y;
          at.z = frame ? frame.z - f.x * frame.s + f.z * frame.c : f.z;
          audio.playRepair("step", cockpit, at, this.lastCarrier);
        }
        this.raised = flags;
      }
    }
    // The last fastening also belongs to a non-nose repair. Don't
    // invent a nose change for a car that came in with body damage.
    if (crossed(.897)) audio.playRepair("fasten", cockpit, position);
  }

  // Emit only the action still visible on this frame. A slow frame or
  // resync must not fire the whole sequence together, or replay a tool.
  step(k, p, seconds, audio, cockpit, position = null) {
    const old = this.progress[k];
    if (!(p > old && p <= 1 && seconds > 0)) return false;
    this.progress[k] = p;
    if (p >= RELEASE) return false;
    if (p >= TIGHTEN) {
      if (old >= TIGHTEN || (RELEASE - p) * seconds < .055) return false;
      audio.playCornerWheelGun?.(k, { isNutOn: true, cockpit, position, duration: (RELEASE - p) * seconds });
      return true;
    }
    if (p >= FIT) {
      if (old < FIT) audio.playWheelHub?.(k, true, cockpit, undefined, position);
    } else if (p >= REMOVE) {
      if (old < REMOVE && (p - REMOVE) * seconds < .10) audio.playWheelHub?.(k, false, cockpit, undefined, position);
    } else if (p >= LOOSEN && p < BACK_OFF && old < LOOSEN && (BACK_OFF - p) * seconds >= .055) {
      audio.playCornerWheelGun?.(k, { isNutOn: false, cockpit, position, duration: (BACK_OFF - p) * seconds });
      return true;
    }
    return false;
  }
}
