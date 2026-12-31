// Each driver steps every car in seat order from the same controls. Never accept
// a transform, winning time or collision from the wire.
import { COMPOUND, FLAG, STATUS, TICK_RATE } from "./sim.js";
import { PitLaneManager } from "./pit-lane.js";
import { STOCK } from "./car-setup.js";
import { rankedWear } from "./tyre-life.js";
import { gridState } from "./presentation.js";
import { carContact } from "./rival-dynamics.js";
import { CAR } from "./rival-pace.js";
import { CLUB_REVISION, ClubDriver } from "./club-driver.js";
import { OnlineBot } from "./online-bots.js";
import { OnlinePedals, pedalStamp } from "./online-pedals.js";
import { RACE_REVISION, hasPedalAids, isMultiRevision, raceLaps, raceTicks } from "./online-format.js";
import { onlineGridSlot } from "./online-grid-layout.js";
import { fnv1a64 } from "./world-colliders.js";

const clamp = x => Math.max(0, Math.min(1, x));

function place(sim, track, seat, count) {
  if (sim.wet || !sim.e.sim_set_grid_pose || !sim.e.sim_apply_car_contact) {
    throw new Error("Online races require the current car on a dry track.");
  }
  const { s: i, lat } = onlineGridSlot(track, seat, count);
  const p = track.center[i], u = track.up[i], t = track.tangent[i];
  const x = u[1] * t[2] - u[2] * t[1], y = u[2] * t[0] - u[0] * t[2], z = u[0] * t[1] - u[1] * t[0];
  const side = lat / Math.sqrt(x*x + y*y + z*z);
  if (!Number.isFinite(side)) throw new Error("No safe starting grid on this circuit.");
  // TRK1 stores the spawn index and exact f32 yaw after its triangle indices.
  const yaw = new DataView(track.tris.buffer, track.tris.byteOffset + track.tris.byteLength + 4, 4).getFloat32(0, true);
  sim.setCompound(COMPOUND.MEDIUM);
  sim.setWear(rankedWear(sim)); // none on older circuits, real life where the circuit has it; the same on every machine
  sim.setGridPose(p[0] + .9*u[0] + x*side, p[1] + .9*u[1] + y*side, p[2] + .9*u[2] + z*side, yaw);
  sim.setSetup(STOCK);
  return gridState(sim);
}

function body(state, out, axes, offset) {
  out.pos = state.pos;
  out.vel = state.linVel;
  out.yawRate = state.angVel[1];
  const q = state.quat;
  const x = 2 * (q[0]*q[2] + q[3]*q[1]), z = 1 - 2 * (q[0]*q[0] + q[1]*q[1]);
  const span = Math.sqrt(x*x + z*z);
  if (span < .001) return false;
  axes[offset] = x / span;
  axes[offset + 1] = z / span;
  return true;
}

// The car following the leader gets less drag and less front load. Fade with
// distance, lateral separation, speed and relative heading, without prediction.
function wake(leader, dx, dz, fx, fz, aligned) {
  const gap = dx * fx + dz * fz;
  const side = Math.abs(dx * fz - dz * fx);
  return gap > 4 && gap < 55 && side < 3
    ? clamp((55-gap)/50) * (1 - side/3) * clamp((leader.speed-15)/30) * aligned : 0;
}

export class OnlineWorld {
  constructor(sims, track, revision = RACE_REVISION, pitLane = null) {
    const n = sims.length;
    const multi = isMultiRevision(revision);
    if (new Set(sims).size !== n) throw new Error("Two to eight distinct cars required.");
    if (multi) {
      if (n < 2 || n > 8) throw new Error("Two to eight distinct cars required.");
    } else {
      if (n !== 2 && n !== 4) throw new Error("Two or four distinct cars required.");
      if (revision !== 1 && !hasPedalAids(revision) && !(n === 4 && revision === CLUB_REVISION)) throw Error("Unsupported race revision.");
    }
    this.revision = revision;
    this.humans = multi ? n : 2;
    this.pedals = hasPedalAids(revision) ? Array.from({ length: this.humans }, () => new OnlinePedals(revision)) : null;
    this.laps = raceLaps(revision);
    this.endTick = raceTicks(revision);
    this.completedLaps = new Uint8Array(n);
    this.lastLapTick = new Uint32Array(n);
    this.ghosted = new Uint8Array(n);
    this.track = track;
    this.sims = sims;
    // Hosted rooms use the same painted service box on every machine.
    // The direct protocol, archived replays and local grid retain their rules.
    this.pits = multi && pitLane?.playerBox ?
      sims.map(() => new PitLaneManager(pitLane, { serviceEnabled: true })) : null;
    this.pitInput = { throttle: 0, brake: 0 };
    this.ahead = { gapM: Infinity, speed: 0 };
    this.states = sims.map((s, i) => place(s, track, i, n));
    const Driver = revision === 1 ? OnlineBot : ClubDriver;
    this.bots = !multi && n === 4 ? [new Driver(track, 2), new Driver(track, 3)] : [];
    this.inputs = sims.map(() => ({ steer: 0, throttle: 0, brake: 0, flags: 0 }));
    this.status = Array(n).fill(STATUS.RUNNING);
    this.out = Array(n).fill(false);
    this.incidents = [];
    this.tick = 0;
    this.result = null;
    this.bodies = sims.map(() => ({}));
    this.axes = new Float64Array(4);
    this.tow = new Float64Array(n);
    this.hit = {};
    const pairs = n * (n - 1) / 2;
    this.damageAfter = new Uint32Array(pairs);
    this.contactAfter = new Uint32Array(pairs);
    this.offAfter = new Uint32Array(n);
  }

  stamp() {
    const r = this.result;
    if (isMultiRevision(this.revision)) {
      const n = this.sims.length;
      const buf = new ArrayBuffer(n * (this.pits ? 44 : 12) + this.damageAfter.length * 4);
      const dv = new DataView(buf);
      let o = 0;
      for (let i = 0; i < n; ++i) {
        dv.setUint32(o, this.status[i] >>> 0, true);
        dv.setUint32(o + 4, (this.completedLaps[i] * 2**18 + this.lastLapTick[i]) >>> 0, true);
        dv.setUint32(o + 8, this.out[i] ? 1 : 0, true);
        o += 12;
        if (this.pits) {
          const p = this.pits[i];
          dv.setUint32(o, p.pitVisits, true);
          dv.setUint32(o + 4, p.speedingPenaltyCount, true);
          dv.setFloat64(o + 8, p.serviceRemaining, true);
          dv.setFloat64(o + 16, p.serviceDuration, true);
          dv.setUint32(o + 24, Number(p.servicedThisVisit) | (p.onPitAsphalt << 1) |
            (p.limiterActive << 2) | (p.unsafeReleaseHold << 3) | ((p.state === "servicing") << 4), true);
          dv.setFloat32(o + 28, p.unsafeHoldElapsed, true);
          o += 32;
        }
      }
      for (let i = 0; i < this.damageAfter.length; ++i) {
        dv.setUint32(o, this.damageAfter[i] >>> 0, true);
        o += 4;
      }
      const meta = fnv1a64(new Uint8Array(buf)).toString(36);
      let ghostMask = 0;
      for (let i = 0; i < n; ++i) if (this.ghosted[i]) ghostMask |= (1 << i);
      return this.revision + ":" + [
        this.tick,
        ...this.sims.map(s => s.stateHash().toString(36)),
        pedalStamp(this.pedals),
        meta,
        ghostMask.toString(36),
        r ? r.winner : "",
        r?.reason ?? "",
      ].join("/");
    }
    const radix = this.bots.length ? 36 : 10;
    // Preserve the original v1/v2 stamps. Use base 36 for the same 64-bit
    // car hashes in v3 to leave room for pedal memory in a 240 byte finish.
    const prefix = this.revision === 1 ? "" : this.revision + ":";
    const aids = this.pedals ? [pedalStamp(this.pedals)] : [];
    // v4 preserves every status bit, the completed lap count and the tick
    // of each last valid crossing. The error flag is the high bit. A race
    // runs at most 216,000 ticks, so the lower 18 bits hold the clock.
    const status = this.status.map((v, i) => {
      if (this.laps === 1) return v.toString(radix);
      const flags = (v >>> 31 ? "-" : "") + (v & 0x7fffffff).toString(36);
      return flags + "." + (this.completedLaps[i] * 2**18 + this.lastLapTick[i]).toString(36);
    });
    return prefix + [this.tick, ...this.sims.map(s => s.stateHash().toString(this.pedals ? 36 : 16)), ...aids,
      ...Array.from(this.damageAfter, v => v.toString(radix)), ...status,
      ...this.bots.map(b => b.stamp()), r ? r.winner : "", r?.reason ?? ""].join("/");
  }

  step(inputs, onRepeatImpact, onContact, staleMask = 0) {
    if (this.result) return this.result;
    const multi = isMultiRevision(this.revision);
    if (multi) {
      for (let i = 0; i < this.sims.length; ++i) this.ghosted[i] = (staleMask & (1 << i)) ? 1 : 0;
    }
    if (this.tick % 10 === 0) for (const bot of this.bots) {
      if (!this.out[bot.seat]) bot.decide(this);
    }
    // All seats read the same previous tick before any car advances.
    if (this.pits) this.updatePits();
    ++this.tick;
    let remaining = 0, last = -1, finishers = 0, first = -1, fault = false, disqualification;
    for (let i = 0; i < this.sims.length; ++i) {
      if (this.out[i]) continue;
      const sim = this.sims[i], q = i < this.humans ? inputs[i] : this.bots[i - this.humans];
      if (multi && q.flags === 32) {
        this.out[i] = true;
        this.incidents.push({ tick: this.tick, kind: "Retirement", seats: [i] });
        disqualification ??= "Retirement";
        continue;
      }
      const applied = this.inputs[i];
      applied.steer = q.steer;
      applied.throttle = q.throttle;
      applied.brake = q.brake;
      applied.flags = q.flags;
      if (i < this.humans && this.pedals) this.pedals[i].apply(sim, this.states[i], q, applied);
      const pit = this.pits?.[i];
      if (pit?.onPitAsphalt) {
        const raw = this.pitInput;
        raw.throttle = applied.throttle / 65535;
        raw.brake = applied.brake / 65535;
        pit.filterInputs(raw, this.states[i].speed);
        applied.throttle = Math.round(raw.throttle * 65535);
        applied.brake = Math.round(raw.brake * 65535);
        applied.flags &= ~(FLAG.BOOST | FLAG.DRS);
      }
      const previous = this.status[i];
      const status = this.status[i] = sim.step(applied.steer, applied.throttle, applied.brake, applied.flags);
      this.states[i] = sim.state();
      if ((status & STATUS.ERROR) || this.states[i].tick !== this.tick) fault = true;
      if (!pit?.onPitAsphalt && (status & STATUS.OFF_TRACK) && !(previous & STATUS.OFF_TRACK) && this.tick >= this.offAfter[i]) {
        this.offAfter[i] = this.tick + TICK_RATE / 2;
        this.incidents.push({ tick: this.tick, kind: "Off track", seats: [i] });
      }
      // Reversing across the line resets the kernel clock. Reject a shortened lap.
      const finished = status & STATUS.LAP_COMPLETE;
      const invalidClock = finished && sim.lapTimeTicks() !== this.tick - this.lastLapTick[i];
      if (invalidClock || (status & (STATUS.LAP_INVALID | STATUS.LIMITS))) {
        const kind = invalidClock ? "Invalid lap clock" : status & STATUS.LIMITS ? "Track limits" : "Missed checkpoint";
        this.out[i] = true;
        this.incidents.push({ tick: this.tick, kind, seats: [i] });
        if (invalidClock || !disqualification || (kind === "Track limits" && disqualification !== "Invalid lap clock")) {
          disqualification = kind;
        }
      } else {
        ++remaining;
        last = i;
        if (finished) {
          this.lastLapTick[i] = this.tick;
          if (++this.completedLaps[i] === this.laps) { ++finishers; first = i; }
        }
      }
    }

    // Resolve all cars on the same tick. A fault voids the race. A single
    // disqualification leaves the rest of the field racing in mixed/multi mode.
    let winner = -1, reason;
    if (fault) reason = "Simulation error";
    else if (remaining <= 1) {
      winner = last;
      reason = disqualification ?? "Ended";
    } else if (finishers) {
      winner = finishers === 1 ? first : -1;
      reason = winner < 0 ? "Dead heat" : "Finish";
    } else if (!multi && this.out[0] && this.out[1]) reason = disqualification;
    else if (this.tick >= this.endTick) reason = "Time limit";
    else {
      this.interact(onRepeatImpact, onContact);
      return null;
    }
    return this.result = { winner, reason, tick: this.tick };
  }

  updatePits() {
    const pits = this.pits, lane = pits[0].pitLane;
    // Snapshot everyone first. Seats are never favoured by iteration order.
    for (let i = 0; i < pits.length; ++i) pits[i].project(this.states[i].pos);
    for (let i = 0; i < pits.length; ++i) {
      if (this.out[i]) continue;
      const pit = pits[i], here = pit._proj;
      if (!here.onPitAsphalt && !pit.onPitAsphalt) continue;
      let blocked = false;
      const ahead = this.ahead;
      ahead.gapM = Infinity;
      ahead.speed = 0;
      for (let j = 0; j < pits.length; ++j) {
        if (j === i || this.out[j] || this.ghosted[j]) continue;
        const other = pits[j]._proj;
        if (!other.onPitAsphalt) continue;
        const gap = other.along - here.along, speed = this.states[j].speed;
        if (gap > 0 && gap < ahead.gapM && Math.abs(other.zOff - here.zOff) < 2.5) {
          ahead.gapM = gap;
          ahead.speed = speed;
        }
        if (gap >= -28 && gap <= 7.5 && speed >= 2.2 && Math.abs(other.zOff - lane.laneZ) < 1.6)
          blocked = true;
      }
      pit.setCarAhead(ahead);
      pit.step(1 / TICK_RATE, this.states[i], this.sims[i], blocked, "M");
    }
  }

  interact(onRepeatImpact, onContact) {
    this.tow.fill(0);
    // A fixed pair order for pileups. Charge damage independently per pair
    // and take only the strongest slipstream each car encountered this tick.
    for (let i = 0, pair = 0; i < this.sims.length; ++i) {
      for (let j = i + 1; j < this.sims.length; ++j, ++pair) {
        if (!this.out[i] && !this.out[j] && !this.ghosted[i] && !this.ghosted[j]) {
          this.interactPair(i, j, pair, onRepeatImpact, onContact);
        }
      }
    }
    for (let i = 0; i < this.sims.length; ++i) {
      if (this.out[i]) continue;
      if (this.ghosted[i]) this.sims[i].setDraftFactor(1, 1);
      else {
        const tow = this.tow[i];
        this.sims[i].setDraftFactor(Math.max(.8, 1 - CAR.towDrag*tow), 1 - .16*tow);
      }
    }
  }

  // Isolated single-car step used by OnlineMultiRollback's exact selective rollback
  // fast path when a mispredicted car stays strictly outside 56 m interaction range
  // of every other car. Returns false if the car triggers DQ/finish/fault so caller
  // can immediately fall back to a full-field rollback.
  stepIsolatedCar(i, q) {
    if (this.out[i] || this.result || q.flags === 32) return false;
    const pit = this.pits?.[i];
    if (pit && (pit.onPitAsphalt || pit.project(this.states[i].pos).onPitAsphalt)) return false;
    const sim = this.sims[i];
    const applied = this.inputs[i];
    applied.steer = q.steer;
    applied.throttle = q.throttle;
    applied.brake = q.brake;
    applied.flags = q.flags;
    if (i < this.humans && this.pedals) this.pedals[i].apply(sim, this.states[i], q, applied);
    const status = this.status[i] = sim.step(applied.steer, applied.throttle, applied.brake, applied.flags);
    this.states[i] = sim.state();
    if (status & (STATUS.ERROR | STATUS.LAP_COMPLETE | STATUS.LAP_INVALID | STATUS.LIMITS)) return false;
    return true;
  }

  interactPair(i, j, pair, onRepeatImpact, onContact) {
    const a = this.states[i], b = this.states[j], x = b.pos[0] - a.pos[0], z = b.pos[2] - a.pos[2];
    const u = this.bodies[i], v = this.bodies[j], f = this.axes;
    if (x*x + z*z > 56*56 || Math.abs(a.pos[1] - b.pos[1]) > 6 || !body(a, u, f, 0) || !body(b, v, f, 2)) return;
    const aligned = clamp((f[0]*f[2] + f[1]*f[3] - .85) / .15);
    this.tow[i] = Math.max(this.tow[i], wake(b, x, z, f[2], f[3], aligned));
    this.tow[j] = Math.max(this.tow[j], wake(a, -x, -z, f[0], f[1], aligned));
    const h = this.hit;
    if (!carContact(u, v, h, f)) return;
    const repeat = this.tick < this.contactAfter[pair];
    if (!repeat) {
      this.incidents.push({ tick: this.tick, kind: "Contact", seats: [i, j] });
      // The local review reads the relative velocity at this contact point
      // before either car receives the impulse or a damage cap is applied.
      onContact?.(this.tick, i, j, h.approach);
    }
    this.contactAfter[pair] = this.tick + TICK_RATE / 2;
    // One shared impulse, opposite signs. WASM subtracts any pending crush
    // impulse itself. Don't charge damage again for every tick of a scrape.
    const speed = Math.min(this.tick >= this.damageAfter[pair] ? 150 : 4.5, h.approach);
    if (speed >= 4.6) {
      this.damageAfter[pair] = this.tick + 56;
      // A second impact can charge damage during the longer contact
      // debounce. Expose it to the replay viewer without altering the log.
      if (repeat) onRepeatImpact?.(this.tick, i, j, h.approach);
    }
    const nx = h.jx / h.impulse, nz = h.jz / h.impulse, y = (a.pos[1] + b.pos[1]) * .5;
    this.sims[i].applyCarContact(h.x, y, h.z, nx, 0, nz, speed, h.impulse, j + 1);
    this.sims[j].applyCarContact(h.x, y, h.z, -nx, 0, -nz, speed, h.impulse, i + 1);
  }
}
