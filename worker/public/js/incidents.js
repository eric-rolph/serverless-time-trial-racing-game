// What has become of the player's car after a crash, and how much help it needs. Plain state holders without
// three.js or the DOM: app.js feeds them the car's state and passes the outcome to the rescue crews, the crowd
// and the flags. Nothing here touches the simulation.

import { GRADE } from "./crowd-react.js";

/** How much help a wreck gets. */
export const HELP = Object.freeze({
  SWEEP: 1,     // the car drove on: marshals clear the debris
  STOPPED: 2,   // a car that cannot continue: marshals, fire pickup, medical car, recovery
  EMERGENCY: 3, // on its roof, on fire, or in among spectators: everybody
});

const STOPPED_V = 1.5;        // m/s: a car slower than this has stopped
const STOPPED_FOR = 2.5;      // s it has to stay stopped before anybody calls it a wreck
const OUT_FOR = 0.4;          // s, when its driver is badly hurt
const FIRE_FOR = 0.3;         // s, when it burns: nobody sits in there and waits
const OVER_UP_Y = 0.35;       // the car's own up vector: below this it lies on its side or its roof
const OVER_V = 3;
const OVER_FOR = 0.7;
const DRIVING_V = 4;          // m/s for MOVED_FOR seconds: it is driving again
const MOVED_FOR = 1.5;
const SERIOUS_SEV = 0.9;      // hardest hit after which a car that stops needs help
const REMEMBER = 12;          // s a hit still explains why the car has stopped
const SWEEP_AFTER = 5;        // s after a hard hit: the car has driven on, clear up behind it

export class WreckWatch {
  constructor() {
    this.pos = [0, 0, 0];     // where the hit that matters happened
    this.normal = [0, 0, 0];
    this.reset();
  }

  reset() {
    this.active = false;      // help has been called for this car
    this.level = 0;
    this.severity = 0;
    this.overturned = false;
    this.fire = false;
    this.among = false;       // went in among spectators
    this.heldBarrier = false;
    this.out = false;         // the driver cannot go on (aftermath.js): nobody waits to see whether he does
    this.stuck = 0;           // s it has been going nowhere since then: wrecked, and nobody trying to drive it
    this._age = Infinity;     // s since the remembered hit
    this._swept = true;
    this._stopped = 0;
    this._over = 0;
    this._moving = 0;
  }

  /** Still tumbling, sliding or standing in the dust of a hard hit. */
  get justHit() { return this._age < 2.5; }

  /** One graded contact of the player's car (see gradeCrash). The hardest recent one is remembered. */
  hit(pos, normal, severity, grade, into = "", held = false) {
    if (!(severity > 0) || grade < GRADE.HARD) return;
    if (this._age <= REMEMBER && severity < this.severity && !((grade === GRADE.HORROR || into) && !this.among)) return;
    this.severity = Math.max(severity, this._age <= REMEMBER ? this.severity : 0);
    this.among = (this._age <= REMEMBER && this.among) || grade === GRADE.HORROR || into !== "";
    this.heldBarrier = !!held && !this.among;
    this._age = 0;
    this._swept = severity < SERIOUS_SEV;
    this.pos[0] = pos.x; this.pos[1] = pos.y; this.pos[2] = pos.z;
    this.normal[0] = normal ? normal.x : 0;
    this.normal[1] = normal ? normal.y : 1;
    this.normal[2] = normal ? normal.z : 0;
  }

  /**
   * Advance with the car's state. `crippled` = it has lost a wheel, `trying` = the driver is on the throttle.
   * Returns what changed, or "":
   *   "wreck"  help is needed at the car now (see level, overturned, fire)
   *   "worse"  the car help was called to now needs more of it
   *   "moved"  that car is driving again
   *   "sweep"  the car drove on from a hard hit: only its debris is left, at `pos`
   */
  update(dt, speed, upY, crippled, burning, trying = false) {
    if (!(dt > 0)) return "";
    if (this._age < Infinity) this._age += dt;
    const over = upY < OVER_UP_Y;
    this._stopped = speed < STOPPED_V ? this._stopped + dt : 0;
    this._over = over && speed < OVER_V ? this._over + dt : 0;
    this._moving = !over && speed > DRIVING_V ? this._moving + dt : 0;

    if (this.active) {
      const beyondDriving = over || !!burning || (!!crippled && !trying);
      this.stuck = beyondDriving && speed < STOPPED_V ? this.stuck + dt : 0;
      if (this._moving >= MOVED_FOR) {
        this.active = false;
        this.stuck = 0;
        this.level = 0;
        this.overturned = this.fire = false;
        this._swept = true;
        return "moved";
      }
      const worse = (this._over >= OVER_FOR && !this.overturned) || (!!burning && !this.fire);
      if (!worse) return "";
      this.overturned ||= this._over >= OVER_FOR;
      this.fire ||= !!burning;
      this.level = HELP.EMERGENCY;
      return "worse";
    }

    const recent = this._age <= REMEMBER;
    if (!recent) this.heldBarrier = false;
    const hurt = (recent && this.severity >= SERIOUS_SEV) || !!crippled || !!burning || (recent && this.among);
    const needsHelp = this._over >= OVER_FOR || (hurt && this._stopped >= STOPPED_FOR) || (this.out && this._stopped >= OUT_FOR) || (!!burning && this._stopped >= FIRE_FOR);
    if (needsHelp) {
      this.active = true;
      this.overturned = this._over >= OVER_FOR;
      this.fire = !!burning;
      this.level = this.overturned || this.fire || this.out || (recent && this.among) ? HELP.EMERGENCY : HELP.STOPPED;
      if (!recent) this.severity = Math.max(SERIOUS_SEV, 0.9);
      this._swept = true;
      return "wreck";
    }
    if (!this._swept && this._age >= SWEEP_AFTER && speed > DRIVING_V) {
      this._swept = true;
      return "sweep";
    }
    return "";
  }
}

/** Seconds a car has to be `stuck` before a run on your own is over and the recovery crew may have it. */
export const giveUpAfter = (overturned, burning = false) => (burning ? 0.5 : overturned ? 4 : 8);

/**
 * Seconds a car may lie on its side or roof before the game puts it back on its wheels. With help on the way
 * it stays where it is: in a race until the crew has had time to reach it, otherwise for the whole rescue.
 */
export function rolloverWait(helpComing, inRace) {
  if (!helpComing) return 2;
  return inRace ? 15 : 75;
}
