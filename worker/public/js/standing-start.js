// Applied commands and physical wheel samples during an AI race start.
// Use simulation ticks, independent of display frames and launch animations.
import { FLAG, TICK_RATE } from "./sim.js";
import { driverWheelIndices } from "./telemetry.js";

const ms = ticks => ticks * 1000 / TICK_RATE;
const loadedSpin = (sim, state, i) => state.wheels[i].slipRatio > .25 && sim.tireLoad(i) > 250;
const seconds = n => n > 0 && n < 10 ? n + " ms" : (n / 1000).toFixed(2) + " s";

export class StandingStart {
  constructor() {
    this.ticks = this.left = this.right = this.either = 0;
    this.at30 = this.at100 = null;
    this.done = false;
  }

  step(sim, state, command) {
    if (this.done) return;
    // Stop sampling if the driver selects reverse.
    if (sim.gear() === 0) { this.done = true; return; }
    this.ticks++;
    if (state.speed > 2 && command.throttle > .05 * 65535 &&
        command.brake < .15 * 65535 && !(command.flags & FLAG.HANDBRAKE)) {
      const corners = driverWheelIndices(state);
      const l = loadedSpin(sim, state, corners[2]), r = loadedSpin(sim, state, corners[3]);
      if (l) this.left++;
      if (r) this.right++;
      // Count simultaneous wheelspin only once on the clock.
      if (l || r) this.either++;
    }
    if (state.speed * 3.6 >= 30) this.at30 ??= ms(this.ticks);
    if (state.speed * 3.6 >= 100) this.at100 = ms(this.ticks);
    this.done = this.at100 != null || this.ticks >= 10 * TICK_RATE;
  }

  report() {
    if (!this.ticks) return null;
    return {
      observedMs: ms(this.ticks), greenTo30Ms: this.at30, greenTo100Ms: this.at100,
      poweredSpinMs: { RL: ms(this.left), RR: ms(this.right), either: ms(this.either) },
    };
  }
}

// At green, an unbraked pedal already above the reaction threshold cannot
// count as a fresh press. The stewards use their own, higher threshold.
const PRESS = .30;
export function launchTrigger(throttle, brake, handbrake) {
  if (brake > .15 || handbrake) return "release";
  if (throttle > .35) return "early";
  return throttle > PRESS ? "held" : "press";
}

export function reacted(trigger, { throttle, brake, handbrake }) {
  if (trigger === "release") return brake < .15 && !handbrake && throttle > .25;
  return trigger === "press" && throttle > PRESS;
}

export const reactionRating = elapsed => elapsed < 100 ? "anticipated" : elapsed < 240 ? "very quick" : elapsed < 420 ? "good" : "slow";

export function standingStartSummary(start) {
  if (!start || start.greenTo30Ms == null) return null;
  const speed = start.greenTo100Ms == null ? 30 : 100;
  const spin = start.poweredSpinMs;
  return {
    heading: "Standing start · Green to " + speed + " km/h in " + seconds(start.greenTo100Ms ?? start.greenTo30Ms),
    detail: spin.either === 0
      ? "No qualifying rear wheelspin recorded in " + seconds(start.observedMs) + "."
      : "Rear wheelspin for " + seconds(spin.either) + " in " + seconds(start.observedMs) +
        ". Left " + seconds(spin.RL) + " · Right " + seconds(spin.RR) + ". Overlap counts once.",
    criteria: "Measured above 25% slip and 250 N load, over 2 m/s, with over 5% throttle, under 15% brake and no handbrake.",
  };
}
