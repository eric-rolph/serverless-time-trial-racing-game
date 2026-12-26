import { CAR_HALF_L } from "./rival-dynamics.js";
import { STATUS, TICK_RATE } from "./sim.js";
import { RaceDistance } from "./race-distance.js";

const LENGTH = 2 * CAR_HALF_L, HOLD = TICK_RATE / 2;
// Reserve a frame for the instant each pair draws level. A failed challenge
// consumes a frame too, so even a long series of swaps has a fixed cost.
export const MAX_CROSSINGS = 32;

export class ReviewPasses {
  constructor(world) {
    this.route = new RaceDistance(world.track);
    const n = world.states.length;
    this.distance = new Float64Array(n);
    this.blocked = new Uint32Array(n);
    this.pairs = [];
    for (let a = 0; a < n; ++a) for (let b = a + 1; b < n; ++b)
      this.pairs.push({ a, b, leader: 0, level: 0, clear: 0, alongside: 0 });
    this.crossings = 0;
    this.events = [];
  }

  // Only used during local reconstruction. Return true when this exact
  // tick needs saving, before we know whether the pass will stick.
  step(world) {
    const { states, tick, status, out, contactAfter } = world;
    if (tick < 4 * TICK_RATE) return false;
    const { distance, blocked, pairs, route } = this;
    for (let i = 0; i < states.length; ++i) {
      const s = states[i], t = route.track.tangent[Math.round(s.lapProgress * route.track.S) % route.track.S];
      const v = s.linVel, forward = v[0]*t[0] + v[1]*t[1] + v[2]*t[2];
      const completed = world.completedLaps?.[i] ?? 0;
      const finished = world.laps > 1 ? completed === world.laps : status[i] & STATUS.LAP_COMPLETE;
      distance[i] = route.at(s, completed);
      if (out[i] || status[i] & STATUS.OFF_TRACK || finished || forward < 5)
        blocked[i] = tick + HOLD;
    }
    // Contact with a third car can change the order too. The world keeps
    // this timer active for half a second after the last touch of a pair.
    for (let k = 0; k < pairs.length; ++k) if (contactAfter[k] > tick) {
      const { a, b } = pairs[k];
      blocked[a] = blocked[b] = tick + HOLD;
    }
    let save = false;
    for (const p of pairs) {
      const { a, b } = p;
      if (tick < blocked[a] || tick < blocked[b]) {
        p.leader = p.level = p.clear = p.alongside = 0;
        continue;
      }
      const gap = distance[a] - distance[b];
      if (!p.leader) {
        if (Math.abs(gap) >= LENGTH) p.leader = Math.sign(gap);
        continue;
      }
      const lead = gap * p.leader;
      if (lead >= LENGTH) {
        p.alongside = p.level = p.clear = 0;
        continue;
      }
      if (lead > -LENGTH) ++p.alongside;
      if (lead >= 0) p.level = 0;
      else if (!p.level && this.crossings < MAX_CROSSINGS) {
        ++this.crossings;
        p.level = tick;
        save = true;
      }
      if (lead > -LENGTH) p.clear = 0;
      else if (!p.clear) p.clear = tick;
      else if (tick - p.clear >= HOLD) {
        if (p.level && p.alongside) this.events.push({
          tick: p.level, kind: "Pass", seats: p.leader > 0 ? [b, a] : [a, b],
          overlapTicks: p.alongside,
        });
        p.leader = -p.leader;
        p.alongside = p.level = p.clear = 0;
      }
    }
    return save;
  }
}
