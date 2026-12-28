// Read-only brake telemetry for audio and instruments. Work in simulation order, once per
// accepted 400 Hz input, so the audio frame rate cannot change pad work.
// The public car exposes spin angle. Prefer direct measurements where present.
import { brakeTarget } from "./brake-reference.js";
import { travelSlip } from "./wheel-contact.js";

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
    this.loaded = new Uint8Array(4);
    this.lockTime = new Float32Array(4);
    this.warning = new Uint8Array(4); // 1 approaching lock, 2 locked

    this.reset();
  }
  reset(temp=150) {
    this.tick = -1;
    this.angle.fill(NaN);
    this.omega.fill(NaN);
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
    this.celsius.fill(250);
    this.heat.fill(discHeat(250));
    this.power.fill(0);
    this.recovery = 0;
    this.clearLocks();
  }
  clearLocks() {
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
    const missing = ((sim?.partFlags?.() ?? 0) >>> 10) & 15;
    for (let i = 0; i < 4; i++) {
      const wheel = state.wheels[i], spin = wheel?.spin;
      const delta = spin - this.angle[i];
      this.angle[i] = Number.isFinite(spin) ? spin : NaN;
      const shaft = sim?.e?.sim_wheel_omega?.(i);
      const attached = wheel && !wheel.detached && !(missing & (1 << i));
      this.omega[i] = !attached ? 0 : Number.isFinite(shaft) ? shaft
        : Number.isFinite(delta) ? (delta - TAU * Math.round(delta / TAU)) / dt : NaN;
      const touching = sim?.e?.sim_wheel_contact?.(i);
      this.loaded[i] = attached && wheel.contact !== false && wheel.load !== 0 &&
        (touching == null ? (wheel.compression ?? .05) > .001 : touching > 0) &&
        sim?.tireLoad?.(i) !== 0 ? 1 : 0;
    }
    this.step(sim, this.omega, this.loaded, dt, input.brake / 65535, speed, along,
      wet, bias, input.throttle / 65535);
    // Catch a brief lock between rendered frames. Never latch a wheel that
    // has left the ground or stopped at the box. Shaft speed rejects stale
    // slip after a release. Use local slip for the actual threshold in bends.
    this.locked = false;
    const braking = this.pressure > .025 && Math.abs(along) > 10 / 3.6;
    for (let i = 0; i < 4; i++) {
      if (!braking || !this.loaded[i]) {
        this.lockTime[i] = this.warning[i] = 0;
        continue;
      }
      const slip = travelSlip(state, state.wheels[i]), tread = Math.abs(this.omega[i]) * .33;
      const slow = !Number.isFinite(tread) || tread < .84 * Math.abs(along);
      const lock = slow && slip <= (wet > .35 ? -.35 : -.45);
      this.lockTime[i] = lock ? .11 : Math.max(0, this.lockTime[i] - dt);
      this.warning[i] = this.lockTime[i] > 0 ? 2 : slip <= (wet > .35 ? -.11 : -.16) ? 1 : 0;
      if (this.warning[i] === 2) this.locked = true;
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
