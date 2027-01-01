// Read-only brake telemetry for audio and instruments. Work in simulation order, once per
// accepted 400 Hz input, so the audio frame rate cannot change pad work.
// The public car exposes spin angle. Prefer direct measurements where present.
import { brakeTarget } from "./brake-reference.js";
import { brakingSlipLevel, travelSlip } from "./wheel-contact.js";
import { TICK_RATE } from "./sim.js";

const REPORT_TICKS = Math.round(.18 * TICK_RATE);

const TAU = 2 * Math.PI;
const clip = x => Math.min(1, Math.max(0, x));
export const discHeat = c => clip((c-85)/860);
function bite(c) {
  return c<180 ? .9+.1*clip((c-25)/155) : 1-.18*clip((c-650)/250);
}
export class RotorTelemetry {
  constructor() {
    this.celsius=new Float64Array(4);
    this.heat=new Float32Array(4);
    this.power=new Float64Array(4);
    this.angle = new Float64Array(4);
    this.omega = new Float64Array(4);
    this.loose = new Float32Array(4); // marbles under each tyre, from a road that changes (sim.tireDirt)
    this.dirt = new Float32Array(4); // fines carried in the tread
    this.carried = new Float32Array(4); // loose rubber and grit on the tyre
    this.loaded = new Uint8Array(4);
    this.lockTime = new Float32Array(4);
    this.frontRun = new Uint16Array(2);
    this.warning = new Uint8Array(4); // 1 onset, 2 severe slip (brief hold for audio)

    this.reset();
  }
  reset(temp=150) {
    this.tick = -1;
    this.angle.fill(NaN);
    this.omega.fill(NaN);
    this.clearRoad();
    this.loaded.fill(0);
    this.clearLocks();
    this.celsius.fill(temp);
    this.heat.fill(discHeat(temp));
    this.power.fill(0);
    this.pressure=this.recovery=0;
    this.harvest=this.charge=NaN;
    this.measured=false;
  }
  // vehicle_pit_service changes the discs but leaves hydraulics and the
  // angular state intact. Resetting pressure here creates a false pad bite.
  service() {
    this.clearRoad();
    this.celsius.fill(250);
    this.heat.fill(discHeat(250));
    this.power.fill(0);
    this.recovery = 0;
    this.clearLocks();
  }
  // A radio call is triggered by one continuous front-wheel lock. The
  // renderer can collect the event after the wheel is rolling again, but
  // cannot count a held audio cue as extra samples or repeat the call.
  takeFrontLock() {
    const recent = this.tick - this.reportTick <= .1 * TICK_RATE;
    this.reportTick = -Infinity;
    return recent;
  }
  clearRoad() {
    this.looseKnown = false;
    this.loose.fill(0);
    this.dirt.fill(0);
    this.carried.fill(0);
  }
  clearLocks() {
    this.fullLockMask = this.easeMask = 0;
    this.frontLockTick = -1;
    this.reportTick = -Infinity;
    this.frontRun.fill(0);
    this.lockTime.fill(0);
    this.warning.fill(0);
    this.locked = false;
  }
  observe(state, sim, input, dt, wet = 0, bias = 0) {
    if (!state?.wheels || !(dt > 0) || !Number.isInteger(state.tick) || this.tick === state.tick) return;
    if (this.tick >= 0 && state.tick !== this.tick + 1) this.reset();
    this.tick = state.tick;
    const q = state.quat, v = state.linVel, speed = state.speed ?? 0;
    let along = speed;
    if (q && v) {
      const x = q[0], y = q[1], z = q[2], w = q[3];
      along = 2*v[0]*(x*z+y*w) + 2*v[1]*(y*z-x*w) + v[2]*(1-2*(x*x+y*y));
    }
    // Read one coherent road sample. A seek or a different circuit
    // must never carry the previous tyre's deposit across to a new car.
    this.looseKnown = ((sim?.features?.() ?? 0) & 32) !== 0 && typeof sim.tireDirt === "function";
    const missing = ((sim?.partFlags?.() ?? 0) >>> 10) & 15;
    let supported = 0;
    for (let i = 0; i < 4; i++) {
      if (this.looseKnown) {
        this.loose[i] = clip(sim.tireDirt(i, 0) || 0);
        this.dirt[i] = clip(sim.tireDirt(i, 1) || 0);
        this.carried[i] = clip(sim.tireDirt(i, 2) || 0);
      }
      const wheel = state.wheels[i], spin = wheel?.spin;
      const delta = spin - this.angle[i];
      this.angle[i] = Number.isFinite(spin) ? spin : NaN;
      const shaft = sim?.e?.sim_wheel_omega?.(i);
      const attached = wheel && !wheel.detached && !(missing & (1 << i));
      this.omega[i] = !attached ? 0 : Number.isFinite(shaft) ? shaft
        : Number.isFinite(delta) ? (delta - TAU * Math.round(delta / TAU)) / dt : NaN;
      const touching = sim?.e?.sim_wheel_contact?.(i);
      const load = sim?.tireLoad?.(i) ?? wheel?.load;
      this.loaded[i] = attached && wheel.contact !== false && wheel.load !== 0 &&
        (touching == null ? (wheel.compression ?? .05) > .001 : touching > 0) &&
        load !== 0 ? 1 : 0;
      if (load > 250) supported |= 1 << i;
    }
    this.step(sim, this.omega, this.loaded, dt, input.brake / 65535, speed, along,
      wet, bias, input.throttle / 65535);
    // Catch a brief lock between rendered frames. Never latch a wheel that
    // has left the ground or stopped at the box. Shaft speed rejects stale
    // slip after a release. Use local slip for the actual threshold in bends.
    this.locked = false;
    const braking = this.pressure > .025 && Math.abs(along) > 10 / 3.6;
    this.fullLockMask = this.easeMask = 0;
    for (let i = 0; i < 4; i++) {
      if (!braking || !this.loaded[i]) {
        this.lockTime[i] = this.warning[i] = 0;
        continue;
      }
      const slip = travelSlip(state, state.wheels[i]), tread = Math.abs(this.omega[i]) * .33;
      const slow = !Number.isFinite(tread) || tread < .84 * Math.abs(along);
      const level = brakingSlipLevel(slip, wet > .35);
      this.lockTime[i] = slow && level >= 2 ? .11 : Math.max(0, this.lockTime[i] - dt);
      this.warning[i] = this.lockTime[i] > 0 ? 2 : level > 0 ? 1 : 0;
      if (this.warning[i] === 2) this.locked = true;
      if (input.brake > 0 && slow && level >= 2) this.easeMask |= 1 << i;
      // Same loaded-wheel gate as the combined-input test. Ignore a
      // release tail, residual slip after a lift and unloaded inside tyres.
      if (input.brake > 0 && slow && level === 3 && (supported & (1 << i)))
        this.fullLockMask |= 1 << i;
    }
    const active = this.frontRun[0] === REPORT_TICKS || this.frontRun[1] === REPORT_TICKS;
    for (let i = 0; i < 2; i++) {
      if (along <= 16 || !(this.fullLockMask & (1 << i))) this.frontRun[i] = 0;
      else if (this.frontRun[i] < REPORT_TICKS) this.frontRun[i]++;
    }
    if (this.frontRun[0] === REPORT_TICKS || this.frontRun[1] === REPORT_TICKS) {
      // Mark the first qualifying tick once, independently of when
      // the renderer consumes the radio event. Two fronts count once.
      if (!active) this.frontLockTick = state.tick;
      if (!active || this.reportTick !== -Infinity) this.reportTick = state.tick;
    }
  }
  step(sim, spin, contact, dt, demand, speed, along, wet, bias, gas) {
    const e=sim?.e, prev=this.pressure;
    const raw=clip(demand);
    const pedal=brakeTarget(raw);
    // Four equal implicit substeps per 400 Hz tick. Also compute mean clamp
    // pressure over the tick so the first frame doesn't get full pad work.
    const k=1/(1+.25*dt/(pedal>=prev?.015:.010)), k2=k*k;
    const mean=pedal+(prev-pedal)*.25*k*(1+k)*(1+k2);
    const line=e?.sim_brake_pressure?.();
    this.pressure=Number.isFinite(line)?clip(line):pedal+(prev-pedal)*k2*k2;
    const stop=demand>.1 && speed<.15 && gas<=.05;
    const transfer=38.8*bias;
    const rear=Math.min(mean*(1630-transfer),(540+.27*along*along)*(1-.30*clip(wet)));
    const volts=sim?.energy?.(), joules=e?.sim_harvested?.();
    const work=Number.isFinite(joules) ? joules-this.harvest : (volts-this.charge)*4000000/.94;
    this.harvest=joules;this.charge=volts;
    this.recovery=work>0 && work<1.04*350000*dt ? clip(work/(350000*dt)) : 0;
    this.measured=Number.isFinite(line) && typeof e?.sim_brake_temp==="function";
    for(let i=0;i<4;i++){
      const omega=Number.isFinite(spin[i]) ? Math.abs(spin[i]) : 0;
      this.power[i]=(i<2 ? mean*(2250+transfer) : rear)*bite(this.celsius[i])*omega;
    }
    const axle=this.power[2]+this.power[3];
    const friction=axle>1 ? 1-clip(this.recovery*350000/axle) : 1;
    for(let i=0;i<4;i++){
      const exact=e?.sim_brake_temp?.(i), held=stop && contact[i];
      if(i>=2)this.power[i]*=friction;
      if(held)this.power[i]=0;
      if(Number.isFinite(exact) && exact>=25 && exact<=1100) {
        this.celsius[i]=exact;
      } else {
        this.measured=false;
        if(!held){
          const temp=this.celsius[i], kelvin=temp+273.15, square=kelvin*kelvin;
          const cooling=.008*(1+.08*speed)*(temp-25)+3.5e-12*Math.max(0,square*square-7.901988e9);
          this.celsius[i]=Math.max(25,Math.min(1100,temp+(this.power[i]/2400-cooling)*dt));
        }
      }
      this.heat[i]=discHeat(this.celsius[i]);
    }
  }
}
