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
const DELAY = { far: { rear: [0, 0.10, 0.15], front: [0.35, 0.45, 0.55] }, near: { rear: [0.70, 0.85, 0.70], front: [1.0, 1.15, 1.1] } };
const DOOR = [2.45, 1.95];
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
        const at = PLACE[near][end][job], stool = STOOLS[at], from = stool ?? [3.35, 1.75, 0], n = [[from[0], from[1]]], stack = STACKS[k < 2 ? 0 : 1];
        if (stool?.[2]) n.push([5.4, 1.75 + 0.12 * job]);
        if (job === 2) n.push([stack[0] + (near === "far" ? (k < 2 ? -0.20 : -0.37) : k < 2 ? 0.24 : 0.10), stack[1] + 0.64]); // to the wheels first, each from his side
        const pick = job === 2 ? n.length - 1 : -1;
        // Carry the far front through the middle of the doorway.
        // The mechanic taking off the old front needs the outer lane.
        const lane = end === "rear" ? -.25 : job === 2 && near === "far" ? 0 : .35;
        n.push([DOOR[0], DOOR[1] + lane]);
        if (near === "far") n.push(end === "front" ? [0.2, 2.15 - 0.45 * job] : [0.2, 0.75 - 0.5 * job]); else if (end === "rear") n.push([1.62 - 0.1 * job, 0.1]);
        this.ways.push(this._way(n, { thick: kinds[k * 3 + job] === 1, stool: !!stool, yaw: !stool ? -side * 1.9 : stool[2] ? -side * Math.PI / 2 : 0, wait: DELAY[near][end][job], pick, load: job === 2 }));
      }
      // The far mechanic arrives first and needs the top tyre. Both
      // pairs use the same doorway, with the rear pair going first.
      const carrier = this.ways[k * 3 + 2];
      carrier.onTop = near === "far";
      carrier.order = (end === "rear" ? 0 : 2) + (carrier.onTop ? 0 : 1);
      this.loads[carrier.order] = carrier;
    }
    this.ways[14] = this._way([[2.55, 3.05]], { yaw: -side * 1.75, wait: 0.5 });
  }

  _way(nodes, o) { return { n: nodes, m: nodes.length + 1, s: 1e9, v: 0, t: 0, queue: 0, frame: 0, held: 1, down: 1, there: true, len: 0, sit: 1, avoidX: 0, avoidZ: 0, at: new Float64Array(3), ...o }; }

  /** Everybody at once on his stool, or at his mark. */
  settle(home) { for (const w of this.ways) if (w) { w.s = home ? 0 : 1e9; w.frame = w.queue = 0; w.v = 0; w.t = 0; w.held = w.down = home ? 0 : 1; w.clear = w.offStack = !home; w.toStack = home ? 0 : Infinity; w.there = !home; w.sit = 1; w.avoidX = w.avoidZ = 0; } }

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
      if (lead && lead.held > 0 && (lead.there || lead.toStack > (w.onTop ? 1.8 : 1.2))) return false;
    }
    if (w.there && w.load && w.down > 0) { w.back = true; w.down = Math.max(0, w.down - dt / 0.7); return false; } // first the wheel comes up from the ground
    let len = 0, stop = -1; const p = this.p, m = w.m; { let x = 0, z = 0; for (let k = 0; k < m; k++) { this._spot(w, k, px, pz); if (k) len += Math.hypot(p[0] - x, p[1] - z); if (k === w.pick) stop = len; x = p[0]; z = p[1]; } } w.len = len;
    w.there = false; if (w.s > len) w.s = len; w.t = home ? 0 : w.t + dt;
    // Stagger the departures from the stools. A carrier still in the
    // aisle has already stood up when the call changes again.
    const delay = hurry && w.load && w.s > 0 ? 0 : w.wait * (hurry ? 0.75 : 1.9);
    let to = home ? -1.35 : w.t < delay ? 0 : (hurry ? 3.7 : 1.7) * (w.load && w.held > 0 ? 0.88 : 1);
    // Brake on the way into the kneel, and again on the way back to the stool.
    const gun = i < 12 && i % 3 === 0;
    if (gun && home) to = Math.max(to, -Math.max(0.22, Math.sqrt(5 * w.s)));
    if (gun && !home) to = Math.min(to, Math.max(0.46, Math.sqrt(Math.max(0, 15 * (len - w.s)))));
    if (home && w.load && w.held === 1 && !w.there) {
      // A call can be cancelled mid-stride. Walk past the doorway
      // before turning back if another wheel still has to go in.
      const next = this.loads[w.order + 1];
      if (next?.held && (next.there || next.toStack > (w.onTop ? 1.8 : 1.2)))
        to = Math.min(1.55, Math.max(0, ((w.onTop ? 2.6 : 2.2) - (w.s - stop)) * 2.6));
      else if (w.onTop && next?.held > .4) {
        // The lower tyre is still upright. Brake into the turn while
        // the other carrier lowers it, then walk the last step in.
        to = Math.max(to, -Math.max(.15, (w.s - stop - 1.48) * 3));
      }
    }
    to *= w.slow ?? 1; if (home && w.s <= 0) to = 0;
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
    if (!home && w.s >= len) { w.there = true; w.down = 0; if (gun) w.v = 0; return false; }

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
          if (w.sit > 0 || (planted(b.feet[0]) && planted(b.feet[1]))) w.sit = Math.min(1, w.sit + dt);
        } else if (w.t > delay - 0.9) w.sit = Math.max(0, w.sit - dt / Math.max(0.48, Math.min(0.83, delay)));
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
      if (j === i) continue; const o = people[j].at, rx = o[0] - x, rz = o[2] - z, d = Math.hypot(rx, rz), front = rx * dx + rz * dz; if (d > 0.72 || front < -0.12) continue;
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
    const fast = Math.abs(w.v) > 2.4;
    const atStack = stop >= 0 && Math.abs(w.s - stop) < .05 && w.held < 1;
    const lead = atStack && this.loads[w.order - 1];
    const bends = atStack && (home || w.held > 0 || !lead || lead.there || lead.offStack);
    let yaw = Math.atan2(dx, dz);
    if (gun && (home || w.stool)) {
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
      const turnIn = hurry ? (near ? 1.2 : rear ? 1.9 : 1.56) : rear ? .95 : .82;
      const finalYaw = (i % 2 ? 1 : -1) * Math.PI / 2;
      yaw += Math.atan2(Math.sin(finalYaw - yaw), Math.cos(finalYaw - yaw)) * smooth(1 - (len - w.s) / turnIn);
    }
    // Face the stack before tipping the wheel. Turning as it goes
    // down sweeps the tread through the neighbouring stack.
    if (atStack || (home && w.load && w.held > 0 && w.s - stop < .82)) {
      const q = STACKS[i < 6 ? 0 : 1];
      const facing = Math.atan2(this.side * q[0] - x, q[1] - z);
      const turn = atStack ? 1 : smooth(1 - (w.s - stop) / .82);
      yaw += Math.atan2(Math.sin(facing - yaw), Math.cos(facing - yaw)) * turn;
    }
    b.place(x, z, yaw, bends ? STOOP : w.load && w.held > 0 ? LOAD : fast ? RUN : WALK);
    if (gun) {
      // On return the last turn through the doorway puts the
      // swinging toe under a knee. Allow for the outside of the boot.
      b.stepWidth = home ? .21 : STEP_WIDTH;
      // The free glove is already beside the leading thigh on the
      // last stride, before the other hand starts reaching for the gun.
      if (home) b.openSide = smooth((w.s - .4) / .55);
      else if (i === 0 || i === 9) b.openSide = smooth(1 - (len - w.s) / .65);
    }
    // With no warning the route can start on the first tick. Pitch the
    // shoulders over the boots as the hips move forward off the cushion.
    if (gun && !home && w.stool && delay < 0.20 && w.s < 0.42) {
      const fold = 1 - smooth(w.s / 0.42);
      b.leanTo += (0.83 - b.leanTo) * fold;
      if (b.lastSeat) b.hipTo[1] = b.lastSeat + (b.hipTo[1] - b.lastSeat) * smooth(w.s / 0.19);
    }
    if (gun && home && w.stool && w.s < 0.85) b.seatHeight = (w.thick ? 0.704 : 0.685) + this.base - this.floor(x);
    b.look[0] = x + Math.sin(yaw) * 4; b.look[1] = bends ? 0.4 : 1.2; b.look[2] = z + Math.cos(yaw) * 4;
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
    const tick = frame ? frame - w.frame : 0, face = b.yaw + b.yawV * tick;
    const lead = tick * Math.min(1, 4.2 / (Math.hypot(b.hipV[0], b.hipV[2]) || 1));
    const s = Math.sin(face), c = Math.cos(face), inward = (k % 2 ? 1 : -1) * Math.PI / 2;
    let x = b.at[0] + b.hipV[0] * lead + s * .36, z = b.at[2] + b.hipV[2] * lead + c * .36;
    let y = .93, yaw = face - inward, flat = 1 - a;
    if (a < 1) { const sx = this.side * stack[0], sy = h * (0.5 + top) + this.floor(this.side * stack[0]), sz = stack[1]; x = sx + (x - sx) * a; y = sy + (y - sy) * a + 0.10 * Math.sin(Math.PI * a); z = sz + (z - sz) * a; }
    if (w.there) { const d = smooth(w.down); x += (wheel.x - x) * d; y += (wheel.y - y) * d; z += (wheel.z - z) * d; yaw += Math.atan2(Math.sin(wheel.yaw - yaw), Math.cos(wheel.yaw - yaw)) * d; flat = 0; }
    // Wait for the tyre itself to leave the bend, even if the
    // carrier has already accelerated towards the door.
    const distance = a * Math.hypot(b.at[0] + .36 * Math.sin(b.yaw) - this.side * stack[0],
      b.at[2] + .36 * Math.cos(b.yaw) - stack[1]);
    w.offStack = distance > .58;
    w.clear = distance > 1.12;
    wheel.x = x; wheel.y = y; wheel.z = z; wheel.yaw = yaw; wheel.flat = flat; if (w.there) return;
    if (w.held > 0 || (Math.abs(b.leanTo - STOOP.lean) < 0.01)) for (let n = 0; n < 2; n++) { const g = n ? -1 : 1, r = 0.355; b.hold(n, "carry", x + c * g * r, y - 0.04, z - s * g * r, -g * c, 0.12, g * s, s, 0.05, c, GRIP.WHEEL, 0.22); }
  }
}
