/**
 * The engine as it is heard: a 90 degree V6 with three crank pins, a turbocharger and an electric motor on the shaft.
 *
 * Every combustion is a sound of its own. Its strength, its moment and its sharpness differ a little from the last one,
 * and the hot gas behind it roars. That is what tells an engine from a horn of the same pitch: a pure pattern of
 * pulses, however well filtered, is a tone. The pulses run through six headers, two collectors and one tailpipe, and
 * a small net of delays stands for the bodywork around them, which colours each note differently.
 *
 * Takes the place of combustion.js on the audio thread: same name, same parameters, same three outputs (tailpipe,
 * airbox, everything small and electric). audio.js goes back to combustion.js if this file cannot be loaded. The two
 * must never meet in one bundle, so what both need lives in sound-math.js.
 */
import { LowRate, sin, tanh, cycleHz } from "./sound-math.js";
export { cycleHz };

const TAU = Math.PI * 2;
const PITCH_MIN = 0.15, PITCH_MAX = 3.5;
const COLD_GAS_MPS = 470;
// Where in the cycle of two turns each cylinder fires. Two cylinders share a crank pin: 90, 150, 90, 150 ... degrees
const FIRE = Float64Array.from([0, 90, 240, 330, 480, 570], (d) => d / 720);
const STRONG = [1.45, 0.62, 0.84, 0.70, 1.26, 1.13]; // no two cylinders breathe alike
const HEADER_M = [0.385, 0.435, 0.395, 0.46, 0.37, 0.43];
const COLLECTOR_M = [0.45, 0.53], TAILPIPE_M = 0.76;
const BODY_MS = [2.76, 4.02, 6.44, 10.32]; // the net of delays
// What the tailpipe gives: chest and throat, the edge of the pulses, their scream, and the roar of the gas.
// A pipe radiates how its flow changes, not the flow, so the edge leads. The lengths and these shares were searched for
// together so that no single note carries the sound: with the pipes all in tune with the firing beat (3rd order) that one
// line held two thirds of the power, and the engine was a siren.
const LOW = 1, MID = 1, PUSH = 5, SCREAM = 2, HARD = 0.08, RUSH = 0.52, JET = 2.35, MOUTH = 1820, LOUD = 0.66;
const LUCK = 0.33; // how much one combustion differs from the next in strength
const LATE = 0.9; // and in degrees of the crank

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const at = (a, i, d) => { const v = a ? (a.length === 1 ? a[0] : a[i]) : d; return Number.isFinite(v) ? v : d; };
const smooth = (a, b, x) => { const u = clamp((x - a) / (b - a), 0, 1); return u * u * (3 - 2 * u); };
const coef = (sec, rate) => 1 - Math.exp(-1 / Math.max(1, sec * rate));



/** A band-pass that can be moved while it sounds; `lp` holds what lies below the band. */
class Band {
  constructor(rate, hz, q) { this.rate = rate; this.a = this.b = 0; this.tune(hz, q); }
  tune(hz, q) { const g = Math.tan(Math.PI * Math.min(hz / this.rate, 0.45)); this.k = 1 / q; this.g = g; this.d = 1 / (1 + g * (g + this.k)); }
  step(x) { const v3 = x - this.b, v1 = this.d * (this.a + this.g * v3), v2 = this.b + this.g * v1; this.a = 2 * v1 - this.a; this.b = 2 * v2 - this.b; this.lp = v2; return this.k * v1; }
}

/** A tube, open or half open at its end: what comes back is `back` times what went in, `sec` later and duller. */
class Tube {
  constructor(rate, most) { this.n = 1; while (this.n < most * rate + 4) this.n <<= 1; this.x = new Float32Array(this.n); this.i = 0; this.low = 0; }
  step(x, delay, back, dull) {
    const p = this.i - delay, f = Math.floor(p), u = p - f, m = this.n - 1, y = this.x[f & m] * (1 - u) + this.x[(f + 1) & m] * u;
    this.low += dull * (y - this.low);
    const out = x + back * this.low;
    this.x[this.i & m] = out; this.i = (this.i + 1) & 0x3fffffff;
    return out;
  }
}

export class EngineVoice {
  constructor(rate = 48000, seed = 0x51f7a3) {
    this.even = false; // true for loops that go round: less luck, no wandering speed
    this.rate = rate; this.seed = seed >>> 0;
    this.crankDeg=0; this.phase=0; this.cycles=0;
    this.nextFire=FIRE.slice(); this.strokes=0; this.lit=0;
    this.hit = new Float64Array(6); this.hitFast = new Float64Array(6); this.rock = 0; this.pop = 0;
    this.kd = new Float64Array(6).fill(0.9); this.ka = .5;
    // The return path dilates with the pitch of a slow replay. Reserve
    // its full cold-gas round trip once, outside the audio callback.
    const tube=metres=>new Tube(rate,2*metres/(COLD_GAS_MPS*PITCH_MIN));
    this.headers=HEADER_M.map(tube);
    this.collectors=COLLECTOR_M.map(tube);
    this.tail=tube(TAILPIPE_M);
    this.body = BODY_MS.map((ms) => ({ x: new Float32Array(Math.max(2, Math.round((ms / 1000) * rate))), i: 0, low: 0 }));
    this.box = [1.9, 3.7].map((ms) => ({ x: new Float32Array(Math.max(2, Math.round((ms / 1000) * rate))), i: 0, low: 0 }));
    const B = (hz, q) => new Band(rate, hz, q);
    this.chest = B(150, 0.8); this.throat = B(420, 0.7); this.edge = B(2100, 0.6); this.roarBand = B(1500, 0.45); this.jet = B(1000, 0.35); this.scream = B(1500, 0.7); this.mouth = B(2600, 0.75);
    this.snorkel = B(190, 1.1); this.trumpet = B(560, 0.9); this.airRush = B(1700, 0.5); this.popBand = B(520, 0.8); this.popEdge = B(1700, 0.9);
    this.whistle = B(2600, 5); this.whistle2 = B(3900, 4); this.flutter = B(1300, 1.8); this.clunk = B(560, 2.2); this.clack = B(1900, 2.4); this.valves = B(2300, 3.2); this.tap = this.tapWas = 0; this.hunt = 0; this.huntTo = 0; this.huntIn = 0; this.motorBody = B(1300, 1.2);
    this.open = 0; this.rev = 900; this.boost = 0; this.heat = 0.4; this.wander = 0; this.wanderTo = 0; this.wanderIn = 0; this.blip = 0; this.dop = 1; this.spin = 0; this.lash = 0; this.lashPh = 0; this.brake = 0; this.speed = 0;
    this.recentLoad = 0;
    this.residual = 0;
    this.bankPressure = this.casePull = this.cover = this.tension = 0;
    this.takeup = 0; this.catchGain = 1; this.cutRpm = 0; this.charge = 1; this.cutOn = false; this.cutIn = 0; this.unburnt = 0; this.pitPh = 0; this.shiftCut = 0; this.cutAge=0; this.lastUp = 0; this.lastBlip = 0; this.lastGear = -1; this.surge = 0; this.surgePh = 0; this.ventOpen=false; this.clunkEnv = 0;
    this.motor = 0; this.motorPh = 0; this.regen = 0; this.spinPh = 0; this.hp = [0, 0, 0, 0]; this.pre = 0;
    this.t15 = coef(0.015, rate); this.t30 = coef(0.030, rate); this.t4 = coef(0.004, rate); this.t100 = coef(0.1, rate); this.t400 = coef(0.4, rate); this.kHp = coef(1 / (TAU * 32), rate);
    this.ctl = 0; this.every = Math.max(1, Math.round(rate / 1500));
    this.pullPeak = 0; this.pullDecay = coef(.28, rate / this.every);
    this.hold = { header: new Float64Array(6), collector: new Float64Array(2), tail: 40, cyc: 40 };
  }

  noise() { let s = this.seed; s ^= s << 13; s ^= s >>> 17; s ^= s << 5; this.seed = s >>> 0; return this.seed / 2147483648 - 1; }

  /** What moves slowly: lengths in samples, resonances, the turbocharger. */
  _control(cyc, open, rpm, redline) {
    const idle = redline >= 10000 ? 3600 : 900;
    const c = COLD_GAS_MPS + 150 * this.heat, r = this.rate, h = this.hold, rev = clamp((rpm - idle) / (redline - idle + 100), 0, 1.1), d = this.dop;
    // A Doppler shift moves the whole sound, its resonances included
    for (let k = 0; k < 6; k++) h.header[k] = ((2 * HEADER_M[k]) / c) * r / d;
    for (let k = 0; k < 2; k++) h.collector[k] = ((2 * COLLECTOR_M[k]) / c) * r / d;
    h.tail = ((2 * TAILPIPE_M) / c) * r / d;
    this.chest.tune((150 + 1.55 * cyc / d) * d, 0.75);
    this.throat.tune((390 + 130 * rev) * d, 0.7);
    this.edge.tune((1750 + 700 * open) * d, 0.6); this.scream.tune((1250 + 500 * open + 300 * rev) * d, 0.7); this.mouth.tune((MOUTH + 900 * open + 500 * rev) * d, 0.75);
    this.roarBand.tune((900 + 900 * open + 500 * rev) * d, 0.42);
    const spool = 1300 + 2700 * this.boost + 700 * rev;
    this.whistle.tune(spool * d, 7); this.whistle2.tune(spool * 1.51 * d, 5);
    this.turboHz = spool * d;
    // Pulses get shorter as the engine turns faster: they last a certain part of a turn
    for (let k = 0; k < 6; k++) {
      this.kd[k] = Math.exp(-(720 * cyc) / (14 + 12 * (1 - open) + 3 * STRONG[(k + 2) % 6]) / r);
    }
    this.ka = Math.exp(-1 / ((0.00013 - 0.00007 * open) * r));
  }

  /**
   * Fills one block of the tailpipe, the airbox and the small parts. `rpm` is the true engine speed, `extras` as in
   * the parameters below; `pitchFactor` is what a listener hears of it (Doppler, playback speed).
   */
  render(pipe, inlet, rpmIn, loadIn, extras = null, aux = null) {
    const n = pipe.length, r = this.rate, h = this.hold, x = extras ?? {};
    for (let i = 0; i < n; i++) {
      const redline = clamp(at(x.redline, i, 7500), 5000, 14000);
      const rpm = clamp(at(rpmIn, i, 900), 500, 15000), load = clamp(at(loadIn, i, 0), 0, 1), gear = clamp(at(x.gear, i, 1), 0, 8);
      const upshift = clamp(at(x.upshift, i, 0), 0, 1), blipIn = clamp(at(x.shiftBlip, i, 0), 0, 1), pit = clamp(at(x.pitLimiter, i, 0), 0, 1), back = clamp(at(x.engineBrake, i, 0), 0, 1);
      this.dop += (clamp(at(x.pitchFactor ?? x.doppler, i, 1), PITCH_MIN, PITCH_MAX) - this.dop) * this.t15;
      this.spin += (clamp(at(x.wheelSpin, i, 0), 0, 1) - this.spin) * this.t30; this.lash += (clamp(at(x.drivetrainLash, i, 0), 0, 1) - this.lash) * (this.lash < 0.02 ? this.t4 : this.t30 * 0.4);
      this.brake += (clamp(at(x.brake, i, 0), 0, 1) - this.brake) * this.t30; this.speed += (clamp(at(x.speed, i, 0), 0, 130) - this.speed) * this.t100;
      this.blip += (blipIn - this.blip) * (blipIn > this.blip ? this.t4 : this.t30);
      const want = Math.max(load, 0.5 * this.blip), was = this.open;
      this.open += (want - this.open) * (want > this.open ? this.t15 : this.t30);
      const idleRpm = redline >= 10000 ? 3600 : 900;
      const open = this.open, rev = clamp((rpm - idleRpm) / (redline - idleRpm + 100), 0, 1.15), idle = clamp(1 - (rpm - idleRpm) / 900, 0, 1);
      this.recentLoad += (open - this.recentLoad) * (open > this.recentLoad ? this.t100 : this.t400);
      const manifold=at(x.manifold,i,-1),vent=at(x.vent,i,-1);
      if(manifold>=0)this.boost+=(clamp(manifold,0,1)-this.boost)*this.t4;
      else this.boost += (open * (0.25 + 0.75 * rev) - this.boost) * (open > 0.3 ? this.t400 : this.t400 * 0.6);
      this.heat += (0.25 + 0.75 * open - this.heat) * this.t400 * 0.4;
      if(vent>=0) {
        if(vent>0 && !this.ventOpen){this.surge=clamp(vent,0,1);this.surgePh=0;}
        this.ventOpen=vent>0;
      } else if(was>.5 && open<=.5 && this.boost>.4 && pit<=.05 && upshift<.05)this.surge=this.boost;

      // Speed never stands quite still: road, combustion and the shafts pull at it
      if (--this.wanderIn <= 0) { this.wanderIn = Math.round(r * (0.03 + 0.05 * (0.5 + 0.5 * this.noise()))); this.wanderTo = this.even ? 0 : this.noise() * (0.0022 + 0.004 * Math.min(1, this.speed / 50) + 0.006 * idle + 0.006 * this.spin); }
      this.wander += (this.wanderTo - this.wander) * this.t30;
      // A race engine does not like to idle: it hunts up and down
      if (--this.huntIn <= 0) { this.huntIn = Math.round(r * (0.25 + 0.35 * (0.5 + 0.5 * this.noise()))); this.huntTo = this.even ? 0 : this.noise() * .013; }
      this.hunt += (this.huntTo - this.hunt) * this.t100;
      let twist = 0;
      if (this.lash > 0.01) { this.lashPh += (17 + 6 * rev) / r; twist = 0.012 * this.lash * sin(TAU * this.lashPh); }
      const cyc = cycleHz(rpm) * (1 + .67*this.wander + this.hunt * idle + twist + .012*this.blip) * this.dop;
      if (--this.ctl <= 0) {
        this.ctl = this.every;
        this._control(cyc, open, rpm, redline);
        // A late selector can arrive once the crank is already turning
        // at the new speed. Retain the recent peak only under road load.
        if (upshift < .001) {
          const pulling = gear > 0 && load > .5 && this.speed > 6 && pit < .05;
          this.pullPeak = pulling ? rpm + Math.max(0, this.pullPeak - rpm) * (1 - this.pullDecay) : 0;
        }
      }

      // Who may not fire: at the limiter, in the pit lane and for a moment in every upshift
      if (rpm > redline - 80 && load > 0.25) { this.cutIn -= 1 / r; if (this.cutIn <= 0) { this.cutOn = !this.cutOn; this.cutIn = this.cutOn ? 0.030 + 0.012 * (0.5 + 0.5 * this.noise()) : 0.024 + 0.008 * (0.5 + 0.5 * this.noise()); } } else { this.cutOn = false; this.cutIn = 0; }
      // AudioParam events end at engagement. A seek or source reset can
      // release the spark even in the middle of a render block. Bound a
      // stale high command beyond the slowest supported 70 ms replay cut.
      if(upshift<.001){this.shiftCut=0;this.cutAge=0;}
      else {
        this.cutAge+=1/r;
        if(upshift-this.lastUp>.2) {
          this.cutRpm = Math.max(rpm, this.pullPeak);
          this.pullPeak = 0;
          this.catchGain = 1;
          this.takeup = 0;
          this.shiftCut=.034-.012*clamp((gear-1)/5,0,1);
        }
        if(this.shiftCut>0)this.shiftCut-=1/r;
        if(upshift>.9 && this.shiftCut<=0)this.shiftCut=1/r;
        if(this.cutAge>.365)this.shiftCut=0;
      }
      this.lastUp=upshift;
      let pitCut = false;
      if (pit > 0.25 && (load > 0.02 || pit > 0.7)) { this.pitPh += 16 / r; if (this.pitPh >= 1) this.pitPh -= 1; pitCut = this.pitPh < 0.55 * pit; }
      const dead = this.cutOn || this.shiftCut > 0 || pitCut;
      if (this.lastGear >= 0 && Math.abs(gear - this.lastGear) > 0.5) this.clunkEnv = Math.max(this.clunkEnv, this.lastGear === 0 ? 1 : (.44-.032*gear)*(.45+.55*load));
      this.lastGear = Math.round(gear);

      // The crank
      const step = cyc / r;
      this.phase+=step;
      if (this.phase>=1) { this.phase-=1; this.cycles++; }
      const position=this.cycles+this.phase;
      this.crankDeg = this.phase * 720;
      let sum0 = 0, sum1 = 0, gas = 0, suck = 0;
      for (let k = 0; k < 6; k++) {
        // Schedule the following stroke in its own cycle. Replacing a phase
        // offset just after firing can otherwise fire the same plug twice.
        const due=this.nextFire[k];
        if (position >= due) {
          const late = Math.min(1, (position-due)/step), luck = this.noise();
          this.strokes++;
          // Unequal scavenging persists across neighbouring firings.
          // Change the relative bank strength in slowly varying runs,
          // never the angle, spark count or measured engine speed.
          if (!k) {
            this.bankPressure += .085*(luck-this.bankPressure);
            this.casePull += .19*(luck-this.casePull);
          }
          let s;
          if (dead) { s = 0.05; this.unburnt = Math.min(this.shiftCut > 0 ? (.98-.079*gear)*load : 2, this.unburnt + 0.35 * load); }
          else {
            s = (0.20 + 0.04 * idle + 0.80 * Math.pow(open, 0.85)) * (1 + (LUCK + 0.12 * (1 - open) + 0.10 * idle) * luck * (this.even ? 0.15 : 1)) * (1 + 0.16 * this.boost);
            // With all cylinders firing at light load, each burns less charge.
            const running = 1 - smooth(.25, .4, idle);
            s *= 1 - .10 * running * smooth(0, .06, open) * (1 - smooth(.11, .25, open));
            let lit = true;
            if (open < .12 && idle < .4) {
              // An aborted cut vents through the open valves on overrun.
              // Do not save fuel for a later, unrelated throttle opening.
              this.unburnt = 0;
              // A feathered pedal sustains combustion. Uneven strokes return as
              // the throttle shuts, strongest just after a lift or under braking.
              const release = Math.max(smooth(.04, .32, this.recentLoad - open), smooth(.36, .8, back));
              const closed = running * (1 - smooth(.005, .11, open));
              const coast = closed * (.36 + .64 * release);
              // The six cylinders draw from a shared plenum. During a
              // hot lift, adjacent cycles can burn in clusters. Update
              // residual charge once per two crank revolutions.
              if (!k) this.residual = .68*this.residual + .32*luck;
              const heat = release * smooth(.41,.78,rpm/redline);
              lit = .5 + .5 * this.noise() < 1 - coast * (.58 - .2 * back - .8*heat*this.residual);
              s += ((lit ? .40 + .24 * luck : .09 + .05 * luck) - s) * coast;
              s *= 1 + .49*heat*closed*this.residual;
              const fuel = closed * release;
              if (lit && fuel > 0 && this.heat > .3 && rev > .25 && .5 + .5 * this.noise() < .02 * (.5 + back) * fuel) {
                // A light trailing pedal gets a softer afterfire than hard
                // engine braking. Fuel left by a spark cut relights separately.
                const pressure = .45 + .55 * smooth(.55, .9, back);
                this.pop = Math.max(this.pop, (.45 + .35 * (.5 + .5 * this.noise())) * fuel * pressure);
              }
            } else if (this.unburnt > .3) {
              // A short overlap can shed very little shaft speed.
              // Scale the catch by the actual change in rotational energy.
              const ratio = this.cutRpm > 0 ? rpm / this.cutRpm : 0;
              const loss = clamp((1-ratio*ratio)*2.5,0,1);
              const catchLoad = this.cutRpm > 0 ? .11 + .77*loss : 1;
              // A close change leaves the plenum charged. Recover over
              // fewer strokes when the shafts barely had to synchronize.
              if (this.cutRpm > 0) {
                this.charge += (1-this.charge)*.9*(1-loss);
                // Reduce the short mount tap as shaft speeds converge.
                // Neither the gear event nor the next firing moves.
                this.catchGain = .8 + .2*loss;
                this.takeup = loss*open;
              }
              this.pop = Math.max(this.pop, catchLoad*Math.min(1.25, .5 + .5 * this.unburnt));
              this.unburnt = 0;
            }
            if (lit) this.lit++;
          }
          // During the dog change the cylinders are pumping, then
          // charge recovers over a few cycles. Taller pairs need less
          // time to take up the same load. Work in firing events so
          // the recovery follows both shaft speed and replay pitch.
          if (this.shiftCut > 0) this.charge = .42+.025*gear;
          else if (this.charge < 1) {
            this.charge += (1-this.charge)*(.036+.013*gear);
            if (this.charge > .999) this.charge=1;
            s *= 1 - open*(1-this.charge);
          }
          if (!dead) this.cutRpm = 0;
          const split = this.even ? 0 : this.bankPressure*((.45+.51*smooth(6500,11000,rpm))*open+.86*idle);
          s *= STRONG[k]*(1+(k & 1 ? split : -split)); this.tap = Math.max(this.tap, luck * luck * 1.4 + 0.15);
          this.hit[k] += s * Math.pow(this.kd[k], late); this.hitFast[k] += s * Math.pow(this.ka, late);
          // The reaction at the mounts changes direction with the bank.
          // Keep the strength of the actual firing, including torque cuts.
          this.rock += (k & 1) ? -s : s;
          const jitter = ((LATE + 1.4 * (1 - open) + 1.2 * idle) / 720) * this.noise() * (this.even ? 0.3 : 1);
          this.nextFire[k]=Math.round(due-FIRE[k])+1+FIRE[k]+jitter;
        }
        this.hit[k] *= this.kd[k]; this.hitFast[k] *= this.ka;
        const flow = this.hit[k] - this.hitFast[k]; gas += flow;
        const wave = this.headers[k].step(flow, h.header[k], -0.46, 0.62);
        if (k & 1) sum1 += wave; else sum0 += wave;
        // Inlet cam lobes keep their mechanical phase even if the spark is cut.
        const camPhase=this.phase-FIRE[k];
        const q = (camPhase < 0 ? 1+camPhase : camPhase) - 0.52; if (q > 0 && q < 0.3) suck += sin(q * 10.472) * (0.85 + 0.15 * STRONG[k]);
      }
      const a = this.collectors[0].step(sum0, h.collector[0], 0.19, 0.5), b = this.collectors[1].step(sum1, h.collector[1], 0.19, 0.5);
      // Gas at the speed of sound steepens every pulse before it reaches the open air
      const joined = (a + b) * (0.9 + 0.7 * open), steep = tanh(joined * 1.14 * (0.75 + 0.55 * open) + 0.16 * joined * joined);
      const wA = this.noise(), wB = this.noise(), flowing = Math.min(2.2, gas) * (0.3 + 0.7 * open);
      // The jet roars inside the pipe too, so its noise carries the notes of the pipe
      const pipeEnd = this.tail.step(steep + JET * (this.even ? 0.9 : 1) * this.jet.step(wA) * flowing, h.tail, -0.22, 0.4);
      this.rock *= 1 - (270 + 3.5 * cyc) / r;
      this.pop *= 1 - 1 / (0.016 * r); if (this.pop < 1e-4) this.pop = 0;
      const push = pipeEnd - this.pre; this.pre = pipeEnd; // what leaves the pipe is the change of the flow
      const rush = this.roarBand.step(wB) * flowing;
      const low = this.chest.step(pipeEnd), mid = this.throat.step(pipeEnd), hard = this.edge.step(push * 3.2 + rush * 0.25);
      const crack = this.pop > 0 ? this.popBand.step(this.pop * (0.4 + 0.6 * wA)) * 2.4 + this.popEdge.step(this.pop * wB) * 1.5 : 0;
      let out = LOW * low + MID * mid + PUSH * push * (0.6 + 0.4 * open) + SCREAM * this.scream.step(push) * (0.4 + 0.6 * open) + HARD * hard * (0.35 + 0.65 * open) + RUSH * rush + crack * 0.6;
      // A closed throttle still pumps air. Let the crank wind down under
      // the short, irregular combustion noise after the accelerator lifts.
      const high = smooth(6500, 11000, rpm);
      // Expose the two banks through the collector when the shafts
      // pick up slack. The charge dies away while the crank keeps turning.
      const release = 1 - open;
      // Share one clutch-speed fade between the intake and crankcase paths.
      const parked = 1-smooth(1,7,this.speed);
      out += high * (.79 * hard * open + (.45 + .64*this.lash + parked*(.27 - .05*this.lash)) * rush + .22*open*(a-b));
      if (release > .15 || this.lash > .01)
        out += smooth(.54,.92,rpm/redline)*(a-b)*((.72 + .54*this.recentLoad)*smooth(.15,1,release) + .95*this.lash);
      // The turning crank still shakes the case behind the driver's seat.
      out += this.rock * release * rev * (.32 + 1.24*this.recentLoad);
      if (rpm < 5550 && redline >= 10000 && !this.even) {
        // Rotating loads on the crankcase and alternating cam drives.
        // Keep phase through the throttle transient. The engine has
        // six firing strokes in one 720-degree cycle.
        const turn = TAU*this.phase, pull = this.casePull;
        const crank = sin(turn*2);
        const torsion = sin(turn*4 + .64*pull);
        const cam = sin(turn*5 + .7);
        const turnLoad = 1 - smooth(3660,5550,rpm);
        const strain = turnLoad*(1 + .56*this.recentLoad - .39*open)*(.134+.185*pull+.083*this.bankPressure);
        out = out*(1-.23*turnLoad) + strain*(crank + .83*torsion + .46*cam);
        if (this.speed < 7 && open > 0) {
          const gulp = Math.max(0,open - this.recentLoad);
          out += parked*turnLoad*gulp*((a-b)*1.57 + 1.6*hard + this.rock);
        }
      }
      this.mouth.step(out); out = this.mouth.lp; // the open end of a pipe lets the highest notes go to the sides

      // The bodywork: four delays that feed each other, dull and short
      const [d0, d1, d2, d3] = this.body, y0 = d0.x[d0.i], y1 = d1.x[d1.i], y2 = d2.x[d2.i], y3 = d3.x[d3.i], g = 0.24, kd = 0.55;
      d0.low += kd * (y0 + y1 + y2 + y3 - d0.low); d1.low += kd * (y0 - y1 + y2 - y3 - d1.low); d2.low += kd * (y0 + y1 - y2 - y3 - d2.low); d3.low += kd * (y0 - y1 - y2 + y3 - d3.low);
      d0.x[d0.i] = out + g * d0.low; d1.x[d1.i] = out + g * d1.low; d2.x[d2.i] = -out + g * d2.low; d3.x[d3.i] = out + g * d3.low;
      if (++d0.i >= d0.x.length) d0.i = 0; if (++d1.i >= d1.x.length) d1.i = 0; if (++d2.i >= d2.x.length) d2.i = 0; if (++d3.i >= d3.x.length) d3.i = 0;
      out = 0.85 * out + 0.20 * (y0 - y1 + y2 - y3);
      if (this.spin > 0.02) { this.spinPh += (18 + 16 * rev) / r; out *= 1 + 0.2 * this.spin * sin(TAU * this.spinPh); }
      const v = tanh(out * LOUD * (1 + 0.6 * (1 - open))); this.hp[0] += this.kHp * (v - this.hp[0]);
      pipe[i] = (v - this.hp[0]) * 1.2;

      // The airbox over the head: the same strokes, sucked in instead of blown out
      // Closing the butterfly sheds flow noise. The cam still opens each
      // port against the manifold vacuum on every induction stroke.
      // Keep that pulsation out of the turbulent part of the signal.
      const admission = (this.shiftCut > 0 ? .79 : 1) * (.1 + .9*open + (.24*this.recentLoad + .14*high)*rev*release);
      const flowIn = admission * suck * (.21+.79*this.charge);
      // Subtract the mean of six 0.30-cycle half sines. Scale by
      // piston speed and engine braking. Free rolling is quieter
      // than driving the engine from the wheels at the same rpm.
      // A raised idle leaves less distance to the same flowing speed.
      // At 8100 rpm the cam pulse is fully established on either engine.
      const strokes = clamp((rpm-idleRpm)/(8100-idleRpm), 0, 1);
      const pumping = strokes * release * (.36 + .61*back + .12*this.recentLoad - .22*high + (idleRpm>900 ? .13*(1-high) : 0)) * (suck - 3.6/Math.PI);
      const breath = flowIn + pumping;
      // Moving the column of air and shaking the case are distinct.
      // Carry the alternating reaction through the lower resonance. Let
      // the throat respond to the uneven inlet pressure, even at speed.
      // Brief stationary blips leave unequal manifold pressure as
      // the next bank draws air. Follow that history back to idle.
      const settle = idle*release*this.recentLoad;
      const knockLoad = this.rock * (.13*idle + .26*open + .19*rev*release + settle);
      // Inlet turbulence varies with each draw. At the top of a pull
      // the pressure waves reach the driver through the ports and walls,
      // with less of the coherent trumpet resonance.
      // A large step unloads the intake before the airbox fills.
      // Dampen the hollow port note for one pressure recovery. Retain
      // the low order through the cut and let the rush return first.
      if (this.takeup > .001) this.takeup -= this.takeup*this.t100;
      else this.takeup = 0;
      // The high-load port gets noisy as the valve flow rises.
      // Keep the lower snorkel frequency clear through the cut.
      const held = open*high;
      // The long intake resonates at half the firing frequency.
      // Lose some coherence there as the ports approach peak flow.
      // Neither the low-speed pulse nor closed-throttle pumping changes.
      const column = breath*(1-.66*held);
      const draw = (.51-.16*held)*column + wB*((.22+.19*this.takeup+.12*held)*flowIn + .8*settle) + admission * ((.35-.23*held)*(a-b) + .47*rush);
      const box0 = this.box[0], box1 = this.box[1], z0 = box0.x[box0.i], z1 = box1.x[box1.i];
      let air = this.snorkel.step(column + knockLoad + .25*pipeEnd) + this.trumpet.step((1-.34*this.takeup)*(draw + (.93-.44*rev)*push)) + .69*this.airRush.step(draw * (.5 + .8*open));
      box0.x[box0.i] = air - 0.45 * z1; box1.x[box1.i] = air + 0.45 * z0; if (++box0.i >= box0.x.length) box0.i = 0; if (++box1.i >= box1.x.length) box1.i = 0;
      air = tanh((air + .32 * (z0 + z1)) * .54); this.hp[1] += this.kHp * 3 * (air - this.hp[1]); air -= this.hp[1]; this.hp[3] += this.kHp * 3 * (air - this.hp[3]);
      inlet[i] = (air - this.hp[3]) * 1.28;
      if (!aux) continue;

      // Turbocharger, motor on the shaft, gears going in
      let small = (this.whistle.step(wB) * 0.7 + this.whistle2.step(wA) * 0.3) * (0.02 + 0.30 * this.boost * (0.35 + 0.65 * open));
      if (this.surge > .01) {
        this.surge *= 1 - 1 / (.112*r);
        this.surgePh += (11 + 17*this.surge) / r;
        // Pressure starts escaping as the inlet closes. Avoid a hard
        // chirp on top of the first unloaded strokes, especially at speed.
        const pulse = .5 + .5*sin(TAU*this.surgePh);
        small += this.flutter.step(wB) * (.24+.76*pulse*pulse) * this.surge
          * (.87+.6*high) * smooth(0,.31,this.surgePh);
      }
      if (this.clunkEnv > 1e-3) { this.clunkEnv *= 1 - 1 / (0.012 * r); small += (this.clunk.step(wA) * 2.2 + this.clack.step(wB) * 1.2) * this.clunkEnv; }
      // Valves and gears of the camshafts: quiet metallic ticks, only to be made out while the engine idles. Each is a knock
      // that rings, not a burst of noise: dozens of those a second run together into static.
      const knock = this.tap - this.tapWas; this.tapWas = this.tap; this.tap *= 1 - 1 / (0.0004 * r);
      const opening = this.speed < 7 && redline >= 10000 && !this.even ? Math.max(0,open-this.recentLoad)*parked*(1-smooth(4000,5500,rpm)) : 0;
      small += this.valves.step(knock) * (.03 + .042 * idle + .79*opening);
      const measured=at(x.deploy,i,-1), recovered=at(x.recover,i,-1);
      const deploy=measured>=0?Math.min(1,measured):open*smooth(8,25,this.speed)*(1-.8*smooth(68,82,this.speed));
      const harvest=recovered>=0?Math.min(1,recovered):Math.max(this.brake,.45*back)*smooth(10,26,this.speed);
      this.motor += (deploy - this.motor) * this.t100; this.regen += (harvest - this.regen) * this.t100;
      this.motorPh += (cyc * 15.6) / r; if (this.motorPh >= 1) this.motorPh -= Math.floor(this.motorPh);
      // Generating and deploying use the same shaft, including through shifts.
      const m = TAU * this.motorPh, q = m;
      const hum = this.motor * 0.033 * (sin(m) + 0.45 * sin(2 * m + 0.4)) + this.regen * 0.034 * (sin(q) + 0.4 * sin(2 * q + 0.6) + 0.18 * sin(3 * q));
      small += this.motorBody.step(hum * (1 + 0.5 * wA)) + (.43 + high * .36) * hum;
      // Secondary motion of the reciprocating assembly. Four reversals
      // per 720 degrees keep winding down even with the fuel shut off.
      // Drive the sound from the actual crank angle, never re-trigger
      // an oscillator on gear engagement. Back torque loads the mounts.
      // With the car in gear the wheels drive the crank even after
      // plenum pressure has decayed. A rolling lift is distinct from
      // free revving, and heavy engine braking already loads the case.
      const driven = gear >= 1 && back > 0
        ? release*clamp(this.speed/32,0,1)*smooth(0,.28,back)*(1-back) : 0;
      const strain = strokes * (.43*open + .33*this.recentLoad + .47*back + .47*driven);
      if (strain > .001) {
        const angle = TAU*this.phase;
        const secondary = sin(4*angle);
        // Cam rotation is half crank speed. Uneven banks load the
        // cover at odd orders of the cam. Retain mechanical contact
        // on the overrun, while combustion pressure bleeds away.
        // On the trailing pedal the short, bright impacts retreat
        // faster than the low vibration. Keep the cam phase running
        // even between strokes with little or no charge.
        const contact = (.27+.73*open)*this.charge;
        const lift = sin(7*angle) + (.36+.31*contact+parked*(.13+.05*contact))*sin(15*angle);
        small += strain * (secondary * (.48 + .26*this.rock + .22*push + .12*driven - .18*held)
          + lift*(.07+.033*open+.032*back+.1*this.lash+.022*secondary+.047*driven-.051*held
            + parked*(.10+.037*open+.028*back+.07*this.lash+.048*secondary+.043*driven-.059*held))
          + (.32+.36*this.lash)*hard + 1.68*contact*knock);
        // The first returning pressure pulse also travels through
        // the engine mounts, ahead of the filtered exhaust note.
        small += open*crack*(1-this.charge)*1.65*this.catchGain;
        // Two paths into the tub. Torque excites the casings quickly,
        // then the upper mesh rings as load comes off. The driven side
        // stays coupled through a lift while the crank drops in pitch.
        if (high > .001 && parked < 1 && redline >= 10000 && !this.even) {
          const drive = open*this.charge;
          const connected = smooth(4.4,7,gear)*smooth(26,58,this.speed);
          const gearLoad = connected*(drive + release*(.2+.3*back));
          this.cover += (gearLoad-this.cover)*this.t100*(gearLoad>this.cover ? .98 : 2.27);
          this.tension += (drive-this.tension)*this.t100*(drive>this.tension ? 4.1 : 1.51);
          const loaded = this.tension, tall = this.cover, torque = drive-loaded;
          const strike = Math.min(1.5,Math.abs(torque)+.9*this.takeup+.56*this.lash);
          const buzz = .79+.44*this.casePull+.12*this.bankPressure+.33*(a-b);
          const bend = .24*this.rock + .66*this.bankPressure;
          const bank = sin(9*angle + bend), head = sin(18*angle + .52*this.casePull);
          const teeth = sin(15*angle+.48*this.rock+.64*this.casePull);
          const hub = sin(5*angle - bend), shell = sin(6*angle+.31*this.rock);
          const edge = sin(12*angle-.29*this.casePull);
          const cut = (1-.32*tall)*(.72*head+.51*edge);
          const snap = strike*(.36*hard+(.26*this.rock+.55*rush+.11*push)*cut);
          const contact = (.51+.35*back-.24*loaded)*release;
          // Under torque the short, hard ring gives way to the firing
          // order. Leave the lower shaft vibration when ignition cuts.
          const clampLoad = clamp((drive-.11)*1.19,0,1);
          const hollow = .50 + .50*clampLoad;
          const loadPath = shell*(.20+.25*loaded + .21*tall) + hub*(.27+.32*contact+.22*tall)
            + bank*(.34+.25*contact+.13*driven) + lift*(.10+.13*drive)
            + hollow*(head*(.16-.06*loaded) + edge*(.19-.07*tall));
          small += strain*high*(1-parked)*buzz*(.95*loadPath + (.40+.29*this.casePull)*tall*teeth*hollow
            + .22*contact*cut + snap);
        }
      }
      this.hp[2] += this.kHp * (small - this.hp[2]); aux[i] = tanh((small - this.hp[2]) * 1.4) * 0.88;
    }
  }
}

if (typeof registerProcessor === "function") {
  registerProcessor("ar01-four", class extends AudioWorkletProcessor {
    static get parameterDescriptors() {
      const slow = (name, defaultValue, minValue, maxValue) => ({ name, defaultValue, minValue, maxValue, automationRate: "k-rate" });
      return [{ name: "rpm", defaultValue: 900, minValue: 600, maxValue: 15000 }, slow("redline",7500,5000,14000), slow("load", 0, 0, 1), slow("wheelSpin", 0, 0, 1), slow("drivetrainLash", 0, 0, 1),
        slow("engineBrake", 0, 0, 1), slow("pitLimiter", 0, 0, 1), slow("shiftBlip", 0, 0, 1), slow("brake", 0, 0, 1), slow("speed", 0, 0, 130), slow("gear", 1, 0, 8),
        slow("deploy",-1,-1,1), slow("recover",-1,-1,1),
        slow("manifold",-1,-1,1), slow("vent",-1,-1,1),
        slow("upshift", 0, 0, 1), slow("pitchFactor", 1, PITCH_MIN, PITCH_MAX), slow("camMode", 0, 0, 4), slow("tvRecede", 0, 0, 1)];
    }
    low = new LowRate(sampleRate, 3);
    engine = new EngineVoice(this.low.rate);
    outs = [null, null, null];
    process(_, outputs, params) {
      const { low, outs } = this, m = low.need(outputs[0][0].length), x = low.inputs(m);
      this.engine.render(x[0], x[1], low.param(params.rpm, m), params.load, params, x[2]);
      for (let c = 0; c < 3; c++) outs[c] = outputs[c]?.[0];
      low.output(outs, m);
      return true;
    }
  });
}
