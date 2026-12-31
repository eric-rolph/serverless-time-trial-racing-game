// Where the crew is between two stops: on stools in the second garage of its team, helmets on, the new wheels stacked in
// their blankets beside the door. When the box is called they get up, take what they need and go to their marks; when
// the car does not come after all they go back the same way. Places are [towards the garages, the way the cars drive]
// in the frame of the box; the building tells whether there is such a garage.
import { smooth, GRIP } from "./pit-body.js";

const SIT = [ // heavy on both feet, or leaning on the knees, or one leg stretched
  { hip: 0.53, back: -0.02, lean: 0.14, left: [0.15, 0.40, 0.18, 0], right: [-0.14, 0.36, -0.16, 0] },
  { hip: 0.53, back: -0.02, lean: 0.52, left: [0.19, 0.34, 0.25, 0], right: [-0.19, 0.38, -0.25, 0] },
  { hip: 0.53, back: -0.05, lean: 0.02, tilt: 0.04, left: [0.12, 0.36, 0.10, 0], right: [-0.17, 0.52, -0.22, 0] },
];
// Face away from the stool. Both boots stay in front of its base while the
// operator leans forward, stands and takes the first step.
const SEATED = { hip: 0.53, back: 0.06, lean: 0.14, left: [0.14, 0.48, 0.15, 0], right: [-0.14, 0.48, -0.15, 0] };
const planted = f => f.t === 1 && Math.hypot(f.tx - f.x, f.tz - f.z) < 0.05;
const UP = { hip: 0.878, back: -0.02, lean: 0.02, sx: 0.03, tilt: 0.03, left: [0.13, 0.10, 0.30, 0], right: [-0.14, 0.16, -0.22, 0] };
const WALK = { hip: 0.872, back: 0, lean: 0.05, left: [0.09, 0, 0.05, 0], right: [-0.09, 0, -0.05, 0] };
const RUN = { hip: 0.85, back: 0, lean: 0.24, left: [0.08, 0, 0.03, 0], right: [-0.08, 0, -0.03, 0] };
const LOAD = { hip: 0.86, back: 0, lean: -0.02, left: [0.11, 0, 0.08, 0], right: [-0.11, 0, -0.08, 0] };
const STOOP = { hip: 0.72, back: -0.12, lean: 0.80, left: [0.20, 0.12, 0.25, 0], right: [-0.19, 0.02, -0.25, 0] };

/** The stools: along the wall between the two garages and along the rear wall. The building draws them here. */
export const STOOLS = Object.freeze([[4.10, 0.92, 0], [4.76, 0.92, 0], [5.42, 0.92, 0], [6.08, 0.92, 0], [6.82, 1.62, 1], [6.82, 2.27, 1], [6.82, 2.92, 1], [6.82, 3.57, 1], [6.82, 4.22, 1], [6.82, 4.87, 1], [6.82, 5.52, 1]].map(Object.freeze));
/** Two stacks of two wheels: those of the rear axle beside the door, those of the front axle behind them. */
export const STACKS = Object.freeze([Object.freeze([3.42, 0.84]), Object.freeze([2.62, 0.84])]);
export const THICK = [0.335, 0.415];            // a front and a rear wheel in its blanket, lying down

// Who sits where, by [corner on the side of the garages, at the front][job]; jobs as in pit-crew.js: gun, wheel off, wheel on
const PLACE = { far: { rear: [1, 2, 0], front: [3, 4, 5] }, near: { rear: [6, 7, -1], front: [8, 9, 10] } };
// Departure times in seconds. The front pair on the near side
// leave room for the upright rear tyre before going through the door.
// A carrier who is already in the aisle never repeats the delay.
const DELAY = {
  far:  { rear: [0, .10, .15], front: [.30, .45, .55] },
  near: { rear: [.08, .19, .70], front: [.47, 3.08, 1.1] },
};
const WALK_OUT = {
  far:  { rear: [0, .20], front: [.32, .86] },
  near: { rear: [.04 * 1.9, .19 * 1.9], front: [3.10, 4.16] },
};
// Box coordinates in metres. The gun operator and the remover use
// the open aisle. A carrier's first stop here is always the stack.
// The near rear takes the wide turn past the kneeling front crew.
const pickup = (axle, across, forward) => [STACKS[axle][0] + across, STACKS[axle][1] + forward];
const AISLE = {
  near: {
    front: [
      [[2.45, 2.70]],
      [[2.45, 3.04]],
      [pickup(0, .24, .64), [2.45, 2.30]],
    ],
    rear: [
      [[2.45, 2.70], [1.14, 2.30], [1.20, .10]],
      [[2.45, 3.04], [1.34, .10]],
      [pickup(1, 0, .708), [2.83, 2.17], [1.04, 2.18], [.92, .10], [.79, -1.84]],
    ],
  },
  far: {
    front: [
      [[2.45, 2.70], [.20, 2.15]],
      [[2.45, 3.68], [.35, 3.47]],
      [pickup(0, -.035, .744), [2.45, 1.95], [-.39, 2.48]],
    ],
    rear: [
      [[2.45, 2.70], [.20, .75]],
      [[2.45, 3.04], [0, 1.32]],
      [pickup(1, -.40, .64), [2.45, 1.70], [.20, -.25], [-.67, -1.84]],
    ],
  },
};
// Distance to the stack at which the next carrier can start back.
// The far rear has the longest crossing and can leave sooner.
const RETURN_ROOM = [4.65, 1.2, 1.8];
const STEP_WIDTH = 0.17;                        // between the two boots through the operator's turn
export const DOOR_AT = 2.15;                    // the front of the building, from the middle of the box

export class PitRoom {
  /** side: +1 when the garages are on the left of the cars. */
  constructor(side, kinds = []) {
    this.side = side; this.open = false;         // whether the building has the second garage
    this.base = 0;                               // height of its floor at the door above the box
    this.ways = []; this.loads = []; this.p = new Float64Array(3);
    for (let k = 0; k < 4; k++) {
      const near = (k % 2 ? -1 : 1) === side ? "near" : "far", end = k < 2 ? "front" : "rear";
      for (let job = 0; job < 3; job++) {
        const stool = STOOLS[PLACE[near][end][job]], load = job === 2;
        const n = [stool ? [stool[0], stool[1]] : [3.35, 2.19]];
        if (stool?.[2]) n.push([5.4, load ? 1.85 : 2.59 + .34 * job]);
        else if (stool) n.push([stool[0], load ? 1.88 : 2.33]);
        const pick = load ? n.length : -1;
        for (const point of AISLE[near][end][job]) n.push(point);
        const yaw = !stool ? -side * 1.9 : stool[2] ? -side * Math.PI / 2 : 0;
        const wait = DELAY[near][end][job];
        const normal = load ? wait * 1.9 : WALK_OUT[near][end][job];
        // Distance along each near-rear route to a waiting point before
        // the far tyre crosses. Gun at [1.15, 1.83], remover at [2.15, 2.25].
        const stopLine = near === "near" && end === "rear" && !load ? (job ? 5.35 : 6.25) : 0;
        this.ways.push(this._way(n, { stopLine, thick: kinds[k * 3 + job] === 1, stool: !!stool, yaw, wait, normal, pick, load }));
      }
      // The far mechanic arrives first and needs the top tyre. Both
      // pairs use the same doorway, with the rear pair going first.
      const carrier = this.ways[k * 3 + 2];
      carrier.onTop = near === "far";
      carrier.order = (end === "rear" ? 0 : 2) + (carrier.onTop ? 0 : 1);
      this.loads[carrier.order] = carrier;
    }
    // Watch from the forward side of the garage. The crossing at
    // the door must stay open until the last operator is inside.
    this.ways[14] = this._way([[2.70, 4.02]], { yaw: -side * 1.75, wait: 0.5, normal: .95 });
  }

  _way(nodes, o) { return { n: nodes, m: nodes.length + 1, s: 1e9, v: 0, t: 0, queue: 0, settle: 0, frame: 0, held: 1, down: 1, there: true, len: 0, sit: 1, avoidX: 0, avoidZ: 0, at: new Float64Array(3), ...o }; }

  /** Everybody at once on his stool, or at his mark. */
  settle(home) { for (const w of this.ways) if (w) { w.s = home ? 0 : 1e9; w.frame = w.queue = w.settle = 0; w.v = 0; w.t = 0; w.bends = false; w.held = w.down = home ? 0 : 1; w.clear = w.offStack = !home; w.toStack = home ? 0 : Infinity; w.there = !home; w.sit = 1; w.avoidX = w.avoidZ = 0; } }

  /** Height of the ground at x: the floor of the garages lies a little higher than the lane and rises towards the rear. */
  floor(x) { const d = x * this.side - DOOR_AT; return !this.open || d < -0.12 ? 0 : (this.base + 0.036) * Math.min(1, (d + 0.12) / 0.16) + 0.024 * Math.max(0, Math.min(1, (d - 2.75) / 1.45)) + 0.016 * Math.max(0, Math.min(1, (d - 4.2) / 1.45)); }

  get lip() { return DOOR_AT - 0.15; }

  /** The visible slab extends 0.15 m past the wall (ambience.js). The hips
   * ease over the threshold, but a planted sole must meet its sharp edge.
   * Start lifting a swinging shoe before the step, right up to touchdown. */
  support(x, foot = null) {
    if (!this.open) return 0;
    const d = x * this.side - this.lip;
    if (d >= 0) return d <= 0.19 ? this.base + 0.036 : this.floor(x);
    const reach = 0.28;
    if (!foot || foot.y <= 0 || d < -reach) return 0;
    const late = Math.min(1, Math.max(0, (foot.t - 0.5) * 3));
    const lead = reach - late * Math.max(0, reach - 0.018 - 5 * foot.y);
    return (this.base + 0.036) * smooth(1 + d / lead) * smooth(foot.y / (0.036 - 0.028 * late));
  }

  /** Whether everybody has arrived. */
  get out() { for (const w of this.ways) if (w && !w.there) return false; return true; }

  _spot(w, i, px, pz) { // corner i of his way; the last one is where he works, which moves with the car
    const p = this.p; if (i >= w.n.length) { p[0] = px; p[1] = pz; } else { p[0] = this.side * w.n[i][0]; p[1] = w.n[i][1]; } return p;
  }

  /**
   * One tick for somebody whose mark is at px, pz. False when he is there and works; otherwise he sits, walks or takes his
   * wheel, and the body is placed. hurry: the car is already in the pit lane.
   */
  guide(i, b, dt, home, hurry, px, pz, people = null) {
    const w = this.ways[i]; if (!w || (w.there && !home)) { if (w) w.back = false; return false; }
    if (home && w.there && w.load && w.down === 1) {
      // Bring the bottom wheel back first. Wait at the mark instead
      // of blocking the door with four upright wheels. A carrier on
      // the far side needs a little more time to cross the box.
      const lead = this.loads[w.order + 1];
      if (lead && lead.held > 0 && (w.order === 2 || lead.there || lead.toStack > RETURN_ROOM[w.order])) return false;
    }
    if (w.there && w.load && w.down > 0) { w.back = true; w.down = Math.max(0, w.down - dt / 0.7); return false; } // first the wheel comes up from the ground
    let len = 0, stop = -1; const p = this.p, m = w.m; { let x = 0, z = 0; for (let k = 0; k < m; k++) { this._spot(w, k, px, pz); if (k) len += Math.hypot(p[0] - x, p[1] - z); if (k === w.pick) stop = len; x = p[0]; z = p[1]; } } w.len = len;
    w.there = false; if (w.s > len) w.s = len; w.t = home ? 0 : w.t + dt;
    // Stagger the departures from the stools. A carrier still in the
    // aisle has already stood up when the call changes again.
    const delay = !hurry ? w.normal : w.load && w.s > 0 ? 0 : w.wait * .75;
    const back = w.load && w.held === 0 ? 1.7 : 1.35;
    let to = home ? -back : w.t < delay ? 0 : (hurry ? 3.7 : 1.7) * (w.load && w.held > 0 ? 0.88 : 1);
    // Brake on the way into the kneel, and again on the way back to the stool.
    const gun = i < 12 && i % 3 === 0;
    if ((gun || w.order === 0) && home) to = Math.max(to, -Math.max(0.22, Math.sqrt(5 * w.s)));
    if (gun && !home) {
      // The near front turns across the loaded rear tyre. Brake before
      // crossing its path, with time for a shorter last step.
      const brake = i < 6 && (i % 2 ? -1 : 1) === this.side ? 7 : 15;
      to = Math.min(to, Math.max(.46, Math.sqrt(Math.max(0, brake * (len - w.s)))));
    }
    if (home && w.load && w.held === 1 && !w.there) {
      // A call can be cancelled mid-stride. Walk past the doorway
      // before turning back if another wheel still has to go in.
      const next = this.loads[w.order + 1];
      if (next?.held && (next.there || next.toStack > RETURN_ROOM[w.order]))
        to = Math.min(1.55, Math.max(0, ((w.onTop ? 2.6 : 2.2) - (w.s - stop)) * 2.6));
      else if (w.onTop && next?.held > .4) {
        // The lower tyre is still upright. Brake into the turn while
        // the other carrier lowers it, then walk the last step in.
        const hold = w.order === 0 ? 1.55 : 1.48; // wider rear tread
        to = Math.max(to, -Math.max(w.order === 0 ? .03 : .15, (w.s - stop - hold) * 3));
      }
    }
    // Give the loaded rear carrier priority. Brake at the walking solver's
    // 9 m/s^2 limit and open the crossing as the wheel goes by. Someone
    // already through on a recall can continue straight to the mark.
    if (!home && w.stopLine && w.s < w.stopLine + 1.45) {
      const carrier = this.loads[0];
      if (!carrier.there && carrier.toStack < 2.85) {
        const room = w.stopLine - w.s + 1.2 * Math.max(0, carrier.toStack - (gun ? 1.35 : .6));
        to = Math.min(to, Math.sqrt(18 * Math.max(0, room)));
      }
    }
    // The near front gun operator crosses the first front tyre's route.
    // Give someone already in the turn time to pass before stepping out.
    if (!home && w.order === 2 && w.held === 1 && w.s === stop) {
      const operator = this.ways[this.side > 0 ? 0 : 3];
      const gap = operator.len - operator.s;
      if (gap > .90 && gap < 2.65) to = 0;
    }
    to *= w.slow ?? 1; if (home && w.s <= 0) to = 0;
    // Leave room for the first carrier to turn away with the
    // top wheel. Approach the open side once it has started moving.
    if (!home && w.load && w.order > 0 && w.s < stop && !w.held) {
      const first = this.loads[w.order - 1];
      // The first front wheel crosses behind the last rear. Leave
      // enough room for the rear to swing out of the door.
      if (!first.there && first.toStack < (w.onTop ? .76 : .62)) {
        const room = stop - w.s - (w.onTop ? .68 : .80);
        to = Math.min(to, Math.max(0, room * 4));
      }
    }
    if (stop >= 0) { // at the stack: he bends, takes his wheel and goes on; or he puts it back
      w.toStack = w.s - stop;
      const by = Math.abs(w.s - stop) < 0.05;
      if (by && !home && w.held < 1) {
        // Resume a partial lift directly if the order changes again.
        const lead = this.loads[w.order - 1];
        // A stalled carrier can still be standing in the doorway
        // with the wheel held out. Allow for the next half-step.
        const through = w.order === 2
          ? lead.offStack && lead.toStack > .52
          : lead?.clear && lead.toStack + .3 * lead.v > 1.30;
        if (w.held > 0 || !lead || lead.there || through) w.held = Math.min(1, w.held + dt / (hurry ? .4 : .75));
        to = 0;
      } else if (by && home && w.held > 0) {
        const after = this.loads[w.order + 1];
        if (!after?.held) w.held = Math.max(0, w.held - dt / .8);
        to = 0;
      }
      if (by && to === 0) w.s = stop;
    }
    w.v += Math.max(-9 * dt, Math.min(7 * dt, to - w.v)); if (to === 0) w.v = 0; const was = w.s; w.s = Math.max(0, Math.min(len, w.s + w.v * dt));
    if (stop >= 0) { if (!home && was < stop && w.s > stop && w.held < 1) w.s = stop; if (home && was > stop && w.s < stop && w.held > 0) w.s = stop; }
    if (!home && w.s >= len) {
      if (gun) w.v = 0;
      // Finish loading the front boot before reaching down. A short-notice
      // change of mark must never keep the operator here indefinitely.
      if (!gun || b.braced() || w.settle >= .75) { w.there = true; w.down = 0; return false; }
      w.settle += dt;
    } else w.settle = 0;

    b.quick = 4.2; b.haste = w.s <= 0 ? 6 : w.load && w.held > 0 ? 8 : 11;
    if (w.s > 0) w.sit = 0;
    if (w.s <= 0 && (home || w.t < (gun ? delay : w.wait))) { // on the stool, or beside the door
      this._spot(w, 0, px, pz);
      const face = w.yaw + (w.stool && !gun ? 0.10 * Math.sin(i * 5.1) : 0);
      const seat = SIT[(i * 5 + (b.clock / 23 | 0)) % 3];
      b.place(p[0], p[1], face, w.stool ? (gun ? SEATED : seat) : UP);
      // Keep both hands free for the turn. Set the feet before taking the seat.
      if (w.stool && gun) {
        if (home) {
          // Finish the turn and both footfalls before taking weight off the boots.
          if (w.sit > 0 || (planted(b.feet[0]) && planted(b.feet[1]))) w.sit = Math.min(1, Math.max(w.sit, .24) + dt);
        } else if (w.t > delay - 0.9) w.sit = Math.max(0, w.sit - dt / Math.max(0.48, Math.min(0.83, delay)));
        if (home && w.sit >= .24) b.haste = 10;
        const stand = 1 - smooth((w.sit - 0.24) / 0.76);
        const rise = home ? stand : 1 - smooth((w.sit - 0.24) / 0.50);
        // The twelve-sided cushion tops out at 0.4975 m. The two suits
        // have different thigh profiles. A lower floor tilts the thigh
        // farther down across the front edge, especially at the first stool.
        const floor = this.floor(p[0]) - this.base;
        const lift = floor < 0.04 ? (w.thick ? 0.0105 : 0.0015) : 0;
        b.seatHeight = (w.thick ? 0.717 : 0.701) - floor + 0.20 * (0.065 - floor) + lift;
        const drop = Math.max(0, 0.065 - floor);
        // At full rest support the folded suit under and just behind the pelvis.
        // The pelvis and boots still travel towards the same standing marks.
        b.seatBend = (w.thick ? 1.06 : 0.71) + 3.6 * drop;
        b.seatDepth = 0.078 + 0.4 * drop + (w.thick && floor < 0.04 ? 0.012 : 0);
        b.seatBack = w.thick ? 0.065 : 0.035;
        b.hipTo[0] += Math.sin(face) * 0.31 * stand; b.hipTo[2] += Math.cos(face) * 0.31 * stand;
        b.hipTo[1] = b.seatHeight + (0.855 - b.seatHeight) * rise;
        // Hinge forward over planted boots before lifting. On the way back,
        // keep the shoulders forward until the suit is carrying the weight.
        const fold = smooth((1 - w.sit) / 0.09) * smooth((w.sit - 0.21) / 0.46);
        const neutral = (0.15 + 0.11 * seat.lean) * (1 - stand) + 0.12 * stand;
        b.leanTo = neutral + ((home ? 0.66 : 0.83) - neutral) * fold;
        // A folded hip rotates the underside of the thigh into the seat.
        // Release the additional clearance as the trunk comes upright.
        if (home) b.seatDepth -= 0.004 * smooth((b.lean - neutral) / 0.30);
      }
      if (gun) b.stepWidth = STEP_WIDTH;
      const n = (b.clock / 6.5 + i * 0.37) % 3, side = i % 2 ? 1 : -1, c = Math.cos(w.yaw), s = Math.sin(w.yaw), to0 = n < 1.6 ? 0.2 : n < 2.4 ? side * 1.4 : -0.6; // most watch the lane, now and then one speaks to his neighbour
      b.look[0] = p[0] + s * 3 + c * to0 * 2; b.look[1] = n < 1.6 ? 1.35 : 1.15; b.look[2] = p[1] + c * 3 - s * to0 * 2; if (w.stool && w.yaw === 0) { b.look[0] -= this.side * 3; }
      if (w.stool && !(gun && w.sit < 0.84)) { b.rest(0, "knee"); b.rest(1, "knee"); } else { b.rest(0); b.rest(1); }
      return true;
    }
    let x = 0, z = 0, dx = 0, dz = 1, left = w.s;
    for (let k = 0; k < m; k++) { this._spot(w, k, px, pz); if (k) { const l = Math.hypot(p[0] - x, p[1] - z) || 1e-6; dx = (p[0] - x) / l; dz = (p[1] - z) / l; if (left <= l || k === m - 1) { x += dx * Math.min(left, l); z += dz * Math.min(left, l); break; } left -= l; } x = p[0]; z = p[1]; }
    if (home && (!w.load || to < 0)) { dx = -dx; dz = -dz; }
    let aside = 0; w.slow = 1; if (people && w.v !== 0) for (let j = 0; j < people.length; j++) { // nobody walks through a colleague: behind one who walks he slows down, round one who stands he steps aside
      if (j === i) continue; const o = people[j].at, rx = o[0] - x, rz = o[2] - z, d = Math.hypot(rx, rz), front = rx * dx + rz * dz;
      // The second rear tyre shares two turns with the far front and
      // near rear gun operators. Leave an extra wheel width in line.
      if (!home && hurry && w.order === 1 && w.held === 1 && front > .35 && d < .72 + THICK[1]) {
        const crossing = j === (this.side > 0 ? 3 : 0) || j === (this.side > 0 ? 6 : 9);
        if (crossing && !this.ways[j].there) w.slow = Math.min(w.slow, .5);
      }
      if (d > 0.72 || front < -0.12) continue;
      const u = this.ways[j], goes = u && !u.there && Math.abs(u.v) > 0.4 && Math.sin(people[j].yaw) * dx + Math.cos(people[j].yaw) * dz > 0.3;
      if (goes) {
        if (front > .08 || j < i && (w.queue < .25 || front >= -.04))
          w.slow = Math.min(w.slow, Math.max(.12, (d - .34) / .38));
      } else aside += (rx * dz - rz * dx >= 0 ? -1 : 1) * (0.72 - d) * 1.1;
    }
    // Resolve a queue where the leader also yields to somebody
    // slightly behind them. Keep priority until clear of the knot.
    if (home || !hurry || w.v > 2.2) w.queue = 0;
    else if (w.slow < .35) w.queue += dt;
    // At walking pace there is no space for a sidestep into the
    // front stack while crossing to collect the first rear tyre.
    if (w.order === 0 && !home && !hurry && w.s < stop && aside * this.side < 0) aside = 0;
    // As the first front tyre leaves its stack, the near-side remover
    // must step around the gun operator on the lane side of the door.
    if (!home && i === (this.side > 0 ? 1 : 4) && w.s > 5.8) {
      const carrier = this.loads[2];
      if (carrier.held === 1 && carrier.toStack < .8) aside = this.side * Math.abs(aside);
    }
    const dodge = Math.max(-0.55, Math.min(0.55, aside)) * Math.min(1, w.s / 0.5);
    if (gun) {
      // The avoidance offset belongs to the floor. Rotating an old lateral
      // offset with a new path segment can move the body across the doorway.
      const ox = dz * dodge - w.avoidX, oz = -dx * dodge - w.avoidZ;
      const k = Math.min(1 - Math.exp(-7 * dt), 1.1 * dt / (Math.hypot(ox, oz) || 1));
      w.avoidX += k * ox; w.avoidZ += k * oz; x += w.avoidX; z += w.avoidZ;
    } else {
      w.off = (w.off || 0) + (dodge - (w.off || 0)) * (1 - Math.exp(-7 * dt)); x += dz * w.off; z -= dx * w.off;
    }
    // Step around the full stack. On return give the trailing
    // knee space to clear the lower tyre before turning for the stool.
    if (w.order === 0 && w.s < stop && (!home || !w.held)) {
      const d = stop - w.s;
      z += .19 * smooth(d / (home ? .27 : .32)) * smooth(home ? (1.14 - d) / .8 : (1.2 - d) / .63);
    }
    const fast = Math.abs(w.v) > 2.4;
    const atStack = stop >= 0 && Math.abs(w.s - stop) < .05 && w.held < 1;
    const lead = atStack && this.loads[w.order - 1];
    const bends = atStack && (home || w.held > 0 || !lead || lead.there || lead.offStack);
    let yaw = Math.atan2(dx, dz);
    if ((gun && (home || w.stool)) || (home && w.order === 0)) {
      // The last leg to a side-wall stool runs straight back to the seat.
      // Turn from the aisle into a backward step instead of facing the
      // cushion and twisting through another half-turn in one stride.
      if (home && w.yaw === 0) {
        const [seat, aisle, door] = w.n;
        if (w.s <= aisle[1] - seat[1])
          yaw = Math.atan2(this.side * (aisle[0] - door[0]), aisle[1] - door[1]);
      }
      // Arrive and depart in front of the stool, facing away from it.
      const turn = smooth(1 - w.s / (home ? 1.75 : 1.25));
      yaw += Math.atan2(Math.sin(w.yaw - yaw), Math.cos(w.yaw - yaw)) * turn;
      x += Math.sin(w.yaw) * 0.37 * turn; z += Math.cos(w.yaw) * 0.37 * turn;
    }
    if (gun && !home) {
      // The outside operator has to turn across the box before kneeling.
      const near = (i % 2 ? -1 : 1) === this.side;
      // The far rear has to come round the axle as well.
      const rear = !near && i >= 6;
      const turnIn = hurry ? (near ? 1.2 : rear ? 1.9 : 2.2) : rear ? .95 : .82;
      // After a brief recall the far front tyre can already be at the mark.
      // Step around its inboard edge before planting for the gun.
      if (!near && i < 6) {
        const gap = len - w.s;
        z -= .14 * smooth(this.loads[2].down / .6) * smooth((2.5 - gap) / .8) * smooth(gap / .90);
      }
      const finalYaw = (i % 2 ? 1 : -1) * Math.PI / 2;
      yaw += Math.atan2(Math.sin(finalYaw - yaw), Math.cos(finalYaw - yaw)) * smooth(1 - (len - w.s) / turnIn);
    }
    // Face the stack before tipping the wheel. Turning as it goes
    // down sweeps the tread through the neighbouring stack.
    // On approach the top carrier turns in the last step, so the
    // trailing leg clears the lower wheel before the knees bend.
    // The rear carrier turns earlier to clear the wider tread.
    const turnDistance = !home && w.order === 0 ? 1.1 : .82;
    const approaching = !home && w.onTop && w.s < stop && !w.held;
    if (atStack || ((approaching || (home && w.load && w.held > 0)) && Math.abs(w.s - stop) < turnDistance)) {
      const q = STACKS[i < 6 ? 0 : 1];
      const facing = Math.atan2(this.side * q[0] - x, q[1] - z);
      const turn = atStack ? 1 : smooth(1 - Math.abs(w.s - stop) / turnDistance);
      yaw += Math.atan2(Math.sin(facing - yaw), Math.cos(facing - yaw)) * turn;
    }
    b.place(x, z, yaw, bends ? STOOP : w.load && w.held > 0 ? LOAD : fast ? RUN : WALK);
    w.bends = bends;
    if (bends) {
      // Follow the tread up with the shoulders. A fixed forward
      // lean puts the visor through the blanket as the wheel rises.
      const rise = smooth(w.held / (hurry ? .24 : .42));
      // Hip and shoulder start higher on the second layer.
      const top = w.onTop ? 1 - rise : 0;
      b.leanTo += (LOAD.lean - STOOP.lean) * rise - .25 * top;
      b.hipTo[1] += .092 * top;
      const squat = w.onTop ? rise : smooth((w.held - .28) / .51);
      b.hipTo[1] += (LOAD.hip - STOOP.hip) * squat - (w.onTop ? 0 : .16 * (1 - squat));
    }
    if (gun) {
      // On return the last turn through the doorway puts the
      // swinging toe under a knee. Allow for the outside of the boot.
      b.stepWidth = home ? .21 : STEP_WIDTH;
      const approach = (i % 2 ? -1 : 1) === this.side ? .68 : .96;
      if (!home && len - w.s < approach) {
        b.braceX = px; b.braceZ = pz;
        b.braceYaw = (i % 2 ? 1 : -1) * Math.PI / 2 + (i < 6 ? .10 : -.10);
        b.brace = smooth((approach - (len - w.s)) / .68);
      }
      // The free glove is already beside the leading thigh on the
      // last stride, before the other hand starts reaching for the gun.
      if (home) b.openSide = smooth((w.s - .4) / .55);
      else if (i === 0 || i === 9) b.openSide = smooth(1 - (len - w.s) / .65);
    }
    // With no warning the route can start on the first tick. Pitch the
    // shoulders over the boots as the hips move forward off the cushion.
    if (gun && !home && w.stool && delay < 0.20 && w.s < 0.42) {
      const fold = 1 - smooth(w.s / 0.42);
      b.leanTo += (.5 - b.leanTo) * fold;
      if (b.lastSeat) b.hipTo[1] = b.lastSeat + (b.hipTo[1] - b.lastSeat) * smooth(w.s / .42);
    }
    if (gun && home && w.stool && w.s < 0.85) b.seatHeight = (w.thick ? 0.704 : 0.685) + this.base - this.floor(x);
    // Lift the gaze with the tread so the visor clears the top edge
    // and the carrier can see the doorway before stepping out.
    b.look[0] = x + Math.sin(yaw) * 4;
    b.look[1] = w.load && (bends || w.held > 0) ? .4 + 1.2 * smooth(w.held) : 1.2;
    b.look[2] = z + Math.cos(yaw) * 4;
    if (w.load && (w.held > 0 || bends)) { /* the hands are on the wheel: see carry() */ } else if (fast) for (let k = 0; k < 2; k++) this._swing(b, k); else { b.rest(0); b.rest(1); }
    return true;
  }

  /** At a run the arms are bent and swing against the legs. */
  _swing(b, k) {
    const s = Math.sin(b.yaw), c = Math.cos(b.yaw), f = b.feet[1 - k], g = k ? -1 : 1, a = Math.max(-1, Math.min(1, ((f.x - b.at[0]) * s + (f.z - b.at[2]) * c) / 0.38)), l = g * (0.26 - 0.05 * Math.max(0, a)), d = 0.10 + 0.20 * a;
    b.hold(k, "run", b.at[0] + c * l + s * d, 1.03 + 0.13 * a, b.at[2] - s * l + c * d, -g * c, -0.1, g * s, s, 0.25 + 0.5 * a, c, GRIP.TUBE, 0.2);
  }

  /** The wheel of corner k while it is not at its mark: `wheel` is filled with its place. Only for those who carry. */
  carry(k, b, wheel, dt) {
    const w = this.ways[k * 3 + 2], rear = k > 1 ? 1 : 0, stack = STACKS[rear], top = w.onTop ? 1 : 0, h = THICK[rear], a = smooth(w.held);
    if (w.there && !w.back) { w.down = Math.min(1, w.down + dt / 0.55); if (w.down >= 1) { wheel.flat = 0; return; } }
    // The hands need their target before the body is solved. Predict
    // this tick of hip travel so the tread need not repeat the previous
    // tick's distance when long and short frames alternate.
    const frame = Math.min(.05, dt);
    if (frame && !w.frame) w.frame = frame;
    w.frame += (frame - w.frame) * (1 - Math.exp(-8 * frame));
    // At a low frame rate the distance in a single normal tick
    // would also let the visor overtake a moving wheel.
    const tick = frame ? frame - Math.min(1 / 55, w.frame) : 0, face = b.yaw + b.yawV * tick;
    const reach = .36 + (rear ? .073 : .04) * (top ? smooth((w.toStack - .65) / .94) : 1);
    const lead = tick * Math.min(1, 4.2 / (Math.hypot(b.hipV[0], b.hipV[2]) || 1));
    const s = Math.sin(face), c = Math.cos(face), inward = (k % 2 ? 1 : -1) * Math.PI / 2;
    let x = b.at[0] + b.hipV[0] * lead + s * reach, z = b.at[2] + b.hipV[2] * lead + c * reach;
    let y = .93, yaw = face - inward, flat = 1 - a;
    if (a < 1) {
      const sx = this.side * stack[0], sy = h * (0.5 + top) + this.floor(sx), sz = stack[1];
      const draw = top ? a : smooth((w.held - .17) / .83);
      x = sx + (x - sx) * draw; z = sz + (z - sz) * draw;
      y = sy + (y - sy) * a + (top ? .10 : .065) * Math.sin(Math.PI * a);
      // The blanket stays where it was laid, even as its owner
      // turns away. Pick up the same seam on the next call.
      const p = w.n[w.pick], parked = Math.atan2(sx - this.side * p[0], sz - p[1]) - inward;
      yaw = parked + Math.atan2(Math.sin(yaw - parked), Math.cos(yaw - parked)) * smooth(w.held / .6);
    }
    if (w.there) {
      // Set the tyre down as the carrier drops to one knee. On a
      // recall, stand up with it before turning towards the garage.
      const rise = smooth((1 - w.down) / .78);
      b.hipTo[1] += (LOAD.hip - b.hipTo[1]) * rise;
      b.leanTo += (LOAD.lean - b.leanTo) * rise;
    }
    if (w.there) { const d = smooth(w.down); x += (wheel.x - x) * d; y += (wheel.y - y) * d; z += (wheel.z - z) * d; yaw += Math.atan2(Math.sin(wheel.yaw - yaw), Math.cos(wheel.yaw - yaw)) * d; flat = 0; }
    // Wait for the tyre itself to leave the bend, even if the
    // carrier has already accelerated towards the door.
    const distance = a * Math.hypot(b.at[0] + reach * Math.sin(b.yaw) - this.side * stack[0],
      b.at[2] + reach * Math.cos(b.yaw) - stack[1]);
    w.offStack = distance > .58;
    w.clear = distance > 1.12;
    wheel.x = x; wheel.y = y; wheel.z = z; wheel.yaw = yaw; wheel.flat = flat; if (w.there) return;
    // Reach for the upper seam when the blanket is flat and
    // settle to either side of the tread as the wheel tips upright.
    if (w.held > 0 || (w.bends && w.s > 0)) for (let n = 0; n < 2; n++) {
      const g = n ? -1 : 1, span = .355 * g;
      b.hold(n, "carry", x + c * span, y - .04 + .118 * flat, z - s * span,
        -g * c, .12, g * s, s, .05, c, GRIP.WHEEL, .22);
    }
  }
}
