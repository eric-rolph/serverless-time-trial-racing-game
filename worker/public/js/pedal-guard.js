// Shared pedal controller. No DOM, device polling or wall clock. Each
// driver owns a separate pressure and slip history.
import { lateralAt } from "./car-data.js";

const bounded = (x, limit) => Math.max(-limit, Math.min(limit, x));
const finite = v => Number.isFinite(v) ? v : 0;
const unit = v => (v > 0 ? (v < 1 ? v : 1) : 0);
// A tyre that corners has this much left for the brakes; a little always stays.
export const pedalShare = use => Math.max(0.25, Math.sqrt(1 - 0.85 * use * use));
// Downforce lets the rear run at a wider angle before it slides.
export const rearRoom = speed => 0.05 * unit((speed - 52) / 24);

const INNER_SHARE = 0.5, INNER_MOST = 0.2;
// Quadratic load-weighted axle braking slip so an unloaded inside tire during
// trail-braking never collapses brake pressure while the heavily loaded outside
// tire still has threshold grip. Smoothly enforces peak slip when straight
// (balanced axle load) so straight-line dry/wet braking stays arrow-straight.
// Falls back to peak slip when suspension compression is unavailable (mocks).
export function computeAxleLock(sr0, sr1, comp0, comp1) {
  const l0 = Math.max(0, -sr0);
  const l1 = Math.max(0, -sr1);
  const peakLock = Math.max(l0, l1);
  const c0 = Math.max(0, comp0);
  const c1 = Math.max(0, comp1);
  if (c0 + c1 <= 1e-4) return peakLock;
  const maxC = Math.max(c0, c1);
  const minC = Math.min(c0, c1);
  const balance = minC / maxC;
  const heavyLock = c0 >= c1 ? l0 : l1;
  const lightLock = c0 >= c1 ? l1 : l0;
  const wH = maxC * maxC;
  const wL = minC * minC;
  const bT = Math.max(0, Math.min(1, (balance - 0.55) / 0.35));
  const bSmooth = bT * bT * (3 - 2 * bT);
  const lightEff = Math.min(lightLock, heavyLock + 0.015 + 0.38 * bSmooth);
  const weighted = (wH * heavyLock + wL * lightEff) / (wH + wL);
  const sT = Math.max(0, Math.min(1, (balance - 0.86) / 0.10));
  const straight = sT * sT * (3 - 2 * sT);
  // The inner wheel may slip twice as much as the outer one, but it has to turn: a
  // locked one steers nothing, smokes and is ground flat.
  return Math.max(weighted + (peakLock - weighted) * straight, Math.min(INNER_MOST, INNER_SHARE * lightLock));
}

// A tyre that has lost its air (track version 3, feature bit 3). One pedal
// feeds both brakes of an axle, so a tyre that holds half of what its
// neighbour holds locks at half the pressure. Following it would give up the
// sound tyre's braking: the stop takes twice as long and more. Past the point
// where that costs more than a dragging wheel, the axle is judged by its
// sounder tyre, as a driver does who brakes on with one wheel locked.
// tyre2.c: from a quarter below the reference pressure (T2_P_FRONT,
// T2_P_REAR, T2_FLAT_FROM) the tyre loses grip in a straight line down to
// nothing left; `lowTyre` is the share of that way.
const REFERENCE_BAR = [1.72, 1.72, 1.65, 1.65], FLAT_FROM = 0.75;
// Measured with the pad's help from 250 km/h, front left low (docs/DRIVING-NEXT.md
// §8 item 16): down to 1.05 bar following the low tyre stops shorter, from
// 0.8 bar down following the sound one does.
export const LOW_FROM = 0.20, LOW_FULL = 0.30;
export function lowTyre(bar, wheel) {
  if (!Number.isFinite(bar)) return 0;
  const ratio = bar / REFERENCE_BAR[wheel];
  return ratio < FLAT_FROM ? unit((FLAT_FROM - ratio) / FLAT_FROM) : 0;
}
/** The axle's slip for the brake help when one of its tyres is low. `lock`
 *  is computeAxleLock of the two; low0 and low1 are lowTyre of each. Two
 *  tyres alike, sound or low, leave it as it is. */
export function soundAxleLock(lock, sr0, sr1, low0, low1) {
  const t = unit((Math.abs(low0 - low1) - LOW_FROM) / (LOW_FULL - LOW_FROM));
  if (!(t > 0)) return lock;
  const sound = Math.max(0, low0 <= low1 ? -sr0 : -sr1);
  return lock + (sound - lock) * t * t * (3 - 2 * t);
}

/** How much of its cornering grip the car uses now, 0..1. */
export function cornerUse(tel, wet) {
  const speed = finite(tel.speed);
  if (!(speed > 4)) return 0;
  const now = unit(Math.abs(finite(tel.yawRate)) * speed / lateralAt(speed, wet));
  return now;
}

/** Hot rear tyres get less wheelspin, 1 = no change. */
export function rearHeat(sim) {
  if (typeof sim?.tireTemp !== "function") return 1;
  const hot = Math.max(finite(sim.tireTemp(2)), finite(sim.tireTemp(3)));
  return 1 - 0.3 * unit((hot - 110) / 25);
}

/** Traction control and ABS for pedals that a foot, a trigger or a thumb moves:
 *  the pedal passes untouched until the tyres slip more than they should. */
// Feedback only. This does not participate in the controller or its state
// stamp. Both axles share a single pedal. The one causing a release matters
// to the driver but is not a command to an independent wheel cylinder.
export class BrakeFeedback {
  constructor() { this.reset(); }
  reset() {
    this.stroke=0;
    this.off();
  }
  off() {
    this.enabled=this.active=this.releasing=false;
    this.depth=this.kick=this.rate=this.axle=this.drop=this.peak=0;
    this.elapsed=1;
    this.applied=0;this.demand=0;
  }
  observe(previous, demand, applied, step, rear, dt, pedal = demand) {
    if (!(dt>0) || !Number.isFinite(applied)) return;
    previous=this.enabled?Math.min(previous,this.applied):previous;
    this.enabled=true;
    this.elapsed+=dt;
    this.applied=applied;
    this.demand=unit(pedal);
    if (!(demand>.014)) {
      this.depth=this.kick=this.peak=this.drop=this.axle=0;
      this.active=this.releasing=false;
      this.elapsed=1;
      return;
    }
    // Count only a slip-driven pressure reduction below BOTH the previous
    // pressure and the current driver/turn limit. Neither pedal travel,
    // steering allowance nor an initial pressure ramp can trigger a valve.
    const relieved=step<0 ? Math.max(0,Math.min(previous,demand)-applied) : 0;
    this.drop=relieved;
    const releasing=relieved>.12*dt;
    if (releasing && !this.releasing && this.elapsed>=.026) {
      if(this.elapsed<=.23)this.rate=1/this.elapsed;
      else this.rate=0;
      this.stroke=(this.stroke+1)&65535;
      this.elapsed=0;
      this.axle=rear?2:1;
      this.peak=0;
    }
    this.releasing=releasing;
    if (releasing) {
      const strength=unit(relieved/(dt*13.8));
      this.peak=Math.max(this.peak,strength);
      this.depth=Math.max(strength,this.depth*(1-12*Math.min(.08,dt)));
      this.axle=rear?2:1;
    } else {
      this.depth*=Math.max(0,1-51*dt);
      if(this.depth<.01)this.depth=0;
    }
    this.kick=this.elapsed<.044 ? (.36+.64*this.peak)*(1-this.elapsed/.044) : 0;
    this.active=releasing || this.kick>0 || this.depth>.052;
    if(!this.active)this.axle=0;
  }
}

/** How tightly the pedals are held. Easy lets no wheel go. Normal catches it late: who stamps on a pedal spins or locks a
 *  wheel for a moment and loses time by it, who feeds it in does not. slip: of the tyre's best; rise: how early a growing slip
 *  is answered; fall: how fast the pedal is taken back; turn: what cornering takes off; angle: more slide of the rear, rad. */
export const TIGHT = Object.freeze({ slip: 1, rise: 1, fall: 1, turn: 1, angle: 0, lock: 1, unlock: 1 });
export const LOOSE = Object.freeze({ slip: 1.55, rise: 0.3, fall: 0.45, turn: 0.4, angle: 0.04, lock: 1.2, unlock: 0.7 });
/** The same under a key, which is either up or fully down: only a hint of it, or the rear would snap round in a bend. */
export const LOOSE_KEY = Object.freeze({ slip: 1.1, rise: 0.85, fall: 0.9, turn: 1, angle: 0, lock: 1.06, unlock: 0.9 });

/** The slip that a new rise is measured from. A gear change takes the drive away for some hundredths of a second, and the
 *  tyre then comes back to the slip it had: that is no wheelspin, so the level from before is forgotten slowly. */
export const afterShift = (slip, before, dt) => Math.max(slip, before - 0.05 * dt);

export class PedalGuard {
  /** online: both computers of a room work the help out for both cars, and recordings are driven again. It stays as it was. */
  constructor(online = false) {
    this.online = online;
    this.feedback=new BrakeFeedback();
    this.reset();
  }

  reset() {
    this.feedback.reset();
    this.gas = this.brake = this.rear = this.front = 0;
    this.gasShare = this.brakeShare = 1;
  }

  limitGas(want, tel, wet, dt, use, heat, hold = TIGHT) {
    // The tyres pull hardest at this much slip; sideways force takes its part of it.
    const target = (wet ? 0.085 : 0.105) * hold.slip * (0.65 + 0.35 * (finite(tel.rearGrip) || 1)) * heat * (1 - 0.4 * hold.turn * use);
    const rear = Math.max(0, tel.rearLon), rise = Math.max(0, rear - this.rear);
    this.rear = this.online ? rear : afterShift(rear, this.rear, dt);
    let step = (target - tel.rearLon) * 60 * dt - 12 * hold.rise * rise;
    const angle = (wet ? 0.064 : 0.09) + hold.angle + rearRoom(tel.speed) * (wet ? 0.6 : 1);
    if (tel.speed > 5) step = Math.min(step, (angle - Math.abs(tel.rearSlip)) * 70 * dt);
    step = Math.min(step, (9 - 7 * unit((use - 0.4) / 0.35)) * dt);
    // Away from a standstill the tyres are still quiet: the gas comes as fast as the foot gave it.
    if (!this.online && tel.speed < 3 && tel.rearLon < 0.5 * target && use < 0.4) step = Math.max(step, 14 * dt);
    const fall = (tel.rearLon > target || rise > 0.004 ? 48 * hold.fall : 14) * dt;
    this.gas = Math.max(0, Math.min(1, want + 0.1, this.gas + Math.max(-fall, step)));
    // At walking pace slip is a large number for a small thing: never let go of the gas altogether.
    if (!this.online && tel.speed < 3) this.gas = Math.max(this.gas, Math.min(want, wet ? 0.25 : 0.55));
    const out = Math.min(want, this.gas);
    this.gasShare = want > 0.05 ? out / want : 1;
    return out;
  }

  limitBrake(want, tel, wet, dt, use, hold = TIGHT) {
    if (tel.soft) hold = TIGHT; // a tyre that is losing air asks for the careful foot
    const base = (wet ? 0.074 : 0.105) * hold.lock * (0.65 + 0.35 * (finite(tel.frontGrip) || 1));
    const side = Math.min(1, Math.abs(tel.frontSlip) / 0.145);
    const target = base * Math.sqrt(Math.max(0.35, 1 - 0.5 * side * side));
    const lock = tel.rearLock > target + 0.012 ? Math.max(tel.frontLock, tel.rearLock - 0.012) : tel.frontLock;
    const front = Math.max(0, lock - 0.016), rise = bounded(front - this.front, 0.075);
    this.front = front;
    const room = target - lock;
    const step = room >= 0
      ? Math.min(14 * dt, (4 + room * 95) * dt - 5.5 * hold.unlock * Math.max(0, rise))
      : Math.max(-14.5 * hold.unlock * dt, room * 65 * dt - 2.8 * hold.unlock * rise);
    const least = lock < 0.26 ? Math.min(want, wet ? 0.1 : 0.15) : 0;
    const before=this.brake;
    this.brake = Math.max(least, Math.min(1, want + 0.12, this.brake + step));
    const out = Math.min(want, this.brake, pedalShare(use));
    this.feedback.observe(before,Math.min(want,pedalShare(use)),out,step,lock>tel.frontLock,dt,want);
    this.brakeShare = want > 0.05 ? out / want : 1;
    return out;
  }

  /** Read-only snapshot of live vehicle speed, wheel slip, load weighting, and
   *  thermal tire grip directly from either the caller's SimStateV1 or wasm linear
   *  memory (never flips Sim._stateBufs). */
  read(sim, simState, out) {
    const e = sim?.e;
    // Resolve optional exact tire loads (N) and thermal grip multipliers [0.88..1.00]
    // identically whether simState is supplied or read directly from wasm memory.
    const extLoads = simState?.tireLoads;
    const hasExtLoads = extLoads && extLoads.length >= 4;
    let l0 = NaN, l1 = NaN, l2 = NaN, l3 = NaN;
    if (hasExtLoads) {
      l0 = extLoads[0]; l1 = extLoads[1]; l2 = extLoads[2]; l3 = extLoads[3];
    } else if (typeof sim?.tireLoad === "function") {
      l0 = sim.tireLoad(0); l1 = sim.tireLoad(1); l2 = sim.tireLoad(2); l3 = sim.tireLoad(3);
    } else if (typeof e?.sim_tire_load === "function") {
      l0 = e.sim_tire_load(0); l1 = e.sim_tire_load(1); l2 = e.sim_tire_load(2); l3 = e.sim_tire_load(3);
    }
    const useFrontLoad = Number.isFinite(l0) && Number.isFinite(l1) && (l0 + l1) > 10;
    const useRearLoad = Number.isFinite(l2) && Number.isFinite(l3) && (l2 + l3) > 10;

    let frontGrip = 1;
    let rearGrip = 1;
    const extGrip = simState?.tireGrip;
    if (typeof extGrip === "number" && Number.isFinite(extGrip) && extGrip > 0) {
      frontGrip = rearGrip = Math.max(0.5, Math.min(1.2, extGrip));
    } else if (extGrip && extGrip.length >= 4) {
      const g0 = extGrip[0], g1 = extGrip[1], g2 = extGrip[2], g3 = extGrip[3];
      if (Number.isFinite(g0) && Number.isFinite(g1) && g0 > 0 && g1 > 0) {
        frontGrip = Math.max(0.5, Math.min(1.2, 0.5 * (g0 + g1)));
      }
      if (Number.isFinite(g2) && Number.isFinite(g3) && g2 > 0 && g3 > 0) {
        rearGrip = Math.max(0.5, Math.min(1.2, 0.5 * (g2 + g3)));
      }
    } else if (typeof sim?.tireGrip === "function") {
      const g0 = sim.tireGrip(0), g1 = sim.tireGrip(1), g2 = sim.tireGrip(2), g3 = sim.tireGrip(3);
      if (Number.isFinite(g0) && Number.isFinite(g1) && g0 > 0 && g1 > 0) {
        frontGrip = Math.max(0.5, Math.min(1.2, 0.5 * (g0 + g1)));
      }
      if (Number.isFinite(g2) && Number.isFinite(g3) && g2 > 0 && g3 > 0) {
        rearGrip = Math.max(0.5, Math.min(1.2, 0.5 * (g2 + g3)));
      }
    } else if (typeof e?.sim_tire_grip === "function") {
      const g0 = e.sim_tire_grip(0), g1 = e.sim_tire_grip(1), g2 = e.sim_tire_grip(2), g3 = e.sim_tire_grip(3);
      if (Number.isFinite(g0) && Number.isFinite(g1) && g0 > 0 && g1 > 0) {
        frontGrip = Math.max(0.5, Math.min(1.2, 0.5 * (g0 + g1)));
      }
      if (Number.isFinite(g2) && Number.isFinite(g3) && g2 > 0 && g3 > 0) {
        rearGrip = Math.max(0.5, Math.min(1.2, 0.5 * (g2 + g3)));
      }
    }
    out.frontGrip = frontGrip;
    out.rearGrip = rearGrip;
    // Low tyres exist only on a circuit with the tyre of track version 3.
    let low0 = 0, low1 = 0, low2 = 0, low3 = 0;
    const bar = typeof sim?.tirePressure === "function" ? i => sim.tirePressure(i)
      : typeof e?.sim_tire_pressure === "function" ? i => e.sim_tire_pressure(i) : null;
    const features = typeof sim?.features === "function" ? sim.features() : e?.sim_features?.() ?? 0;
    if (bar && (features & 8)) {
      low0 = lowTyre(bar(0), 0); low1 = lowTyre(bar(1), 1);
      low2 = lowTyre(bar(2), 2); low3 = lowTyre(bar(3), 3);
    }

    out.soft = Math.max(low0, low1, low2, low3) > 0;
    if (simState?.wheels?.length === 4) {
      const w = simState.wheels;
      const a = w[0], b = w[1], c = w[2], d = w[3];
      const sr0 = finite(a.slipRatio), sr1 = finite(b.slipRatio);
      const sr2 = finite(c.slipRatio), sr3 = finite(d.slipRatio);
      out.speed = finite(simState.speed);
      out.steerAngle = 0.5 * (finite(a.steer) + finite(b.steer));
      out.frontSlip = 0.5 * (finite(a.slipAngle) + finite(b.slipAngle));
      out.rearSlip = 0.5 * (finite(c.slipAngle) + finite(d.slipAngle));
      out.rearLon = Math.max(sr2, sr3);
      out.rearMinLon = Math.min(sr2, sr3);
      out.rearLock = soundAxleLock(computeAxleLock(sr2, sr3, useRearLoad ? l2 : finite(c.compression), useRearLoad ? l3 : finite(d.compression)), sr2, sr3, low2, low3);
      out.frontMinLon = Math.min(sr0, sr1);
      out.frontLock = soundAxleLock(computeAxleLock(sr0, sr1, useFrontLoad ? l0 : finite(a.compression), useFrontLoad ? l1 : finite(b.compression)), sr0, sr1, low0, low1);
      out.yawRate = finite(simState.angVel?.[1]);
      return out;
    }
    if (!e?.memory || !e?.sim_state_ptr) {
      out.speed = finite(simState?.speed);
      out.steerAngle = 0;
      out.frontSlip = 0;
      out.rearSlip = 0;
      out.rearLon = 0;
      out.rearMinLon = 0;
      out.rearLock = 0;
      out.frontMinLon = 0;
      out.frontLock = 0;
      out.yawRate = finite(simState?.angVel?.[1]);
      return out;
    }
    const ptr = e.sim_state_ptr();
    if (this._liveDv?.buffer !== e.memory.buffer || this._liveDv.byteOffset !== ptr) {
      this._liveDv = new DataView(e.memory.buffer, ptr, 200);
    }
    const dv = this._liveDv;
    const read = offset => finite(dv.getFloat32(offset, true));
    const wheel = (i, offset) => read(56 + i * 32 + offset);
    const sr0 = wheel(0, 24), sr1 = wheel(1, 24);
    const sr2 = wheel(2, 24), sr3 = wheel(3, 24);
    out.speed = read(184);
    out.steerAngle = 0.5 * (wheel(0, 16) + wheel(1, 16));
    out.frontSlip = 0.5 * (wheel(0, 28) + wheel(1, 28));
    out.rearSlip = 0.5 * (wheel(2, 28) + wheel(3, 28));
    out.rearLon = Math.max(sr2, sr3);
    out.rearMinLon = Math.min(sr2, sr3);
    out.rearLock = soundAxleLock(computeAxleLock(sr2, sr3, useRearLoad ? l2 : wheel(2, 20), useRearLoad ? l3 : wheel(3, 20)), sr2, sr3, low2, low3);
    out.frontMinLon = Math.min(sr0, sr1);
    out.frontLock = soundAxleLock(computeAxleLock(sr0, sr1, useFrontLoad ? l0 : wheel(0, 20), useFrontLoad ? l1 : wheel(1, 20)), sr0, sr1, low0, low1);
    out.yawRate = read(48);
    return out;
  }
}

// Observe the pressure the seat actually received, including during a network stall.
export class DriverFeedback {
  constructor() {
    this.world=null;
    this.tick=-1;
    this.age=0;
  }
  read(world,seat,input,gas,brake,idle,dtMs) {
    const same=world && world===this.world && world.tick===this.tick;
    this.age=same ? this.age+Math.max(0,dtMs) : 0;
    this.world=world;
    this.tick=world?.tick??-1;
    const controls=world?.inputs?.[seat];
    const guard=world?.pedals?.[seat]?.guard;
    const feedback=world ? guard?.feedback : input?.brakeFeedback;
    this.gas=world?(controls?.throttle??0)/65535:gas;
    this.brake=world?(controls?.brake??0)/65535:brake;
    // In online races use the accepted seat's pre-ABS sample. A local device
    // may have advanced several packets while the world is still waiting.
    const pedal=world?undefined:input?.brakePedal;
    this.demand=unit(pedal ?? (feedback?.enabled ? feedback.demand : undefined) ?? this.brake);
    this.enabled=!!feedback?.enabled;
    // Drop held pedal cues together if an online tick stops advancing.
    this.fresh=this.age<49;
    this.active=!idle && this.enabled && !!feedback?.active && this.fresh;
    this.stroke=feedback?.stroke??-1;
    this.relief=this.active?Math.max(feedback.depth,.37*feedback.peak):0;
    this.axle=this.active?feedback.axle:0;
    this.kick=this.active?Math.max(0,feedback.kick-this.age/44):0;
    this.rate=this.active?feedback.rate:0;
    this.tc=!idle && !!(world ? guard && guard.gasShare<.94 : input?.tcIntervening);
    return this;
  }
}
