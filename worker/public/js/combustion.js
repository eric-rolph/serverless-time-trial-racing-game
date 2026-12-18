// AR-01 four-stroke inline four. Runs at audio rate, with no per-sample
// allocation. These acoustic delays and pulse shapes are voiced for this car.
// A tube returns a damped reflection. Time of flight stays fixed as revs rise.
class Tube {
  constructor(rate, ms, reflection) {
    this.line = new Float32Array(Math.max(1, Math.round(rate * ms / 1000)));
    this.reflection = reflection;
    this.alpha = 1 - Math.exp(-1 / (rate * 0.000046));
    this.i = this.loss = 0;
  }

  step(pressure) {
    const wave = this.line[this.i];
    this.loss += this.alpha * (wave - this.loss);
    this.line[this.i] = pressure + this.reflection * this.loss;
    if (++this.i === this.line.length) this.i = 0;
    return wave;
  }
}

// Successive firings in 1-3-4-2 order. The paired primaries meet at a
// collector, with slightly different lengths and pulse energies.
const STRENGTH = [1, 0.72, 0.90, 0.77];

export class Combustion {
  constructor(rate) {
    this.rate = rate;
    this.seed = 7654321;
    this.cutSeed = 0x51a7c3d9;
    this.phase = 1;
    this.cylinder = 3;
    this.speed = 1;
    this.pressure = this.front = this.flow = this.rush = this.tick = 0;
    this.unburned = 0;
    this.popEnergy = 0;
    this.primaryA = new Tube(rate, 1.71, -0.42);
    this.primaryB = new Tube(rate, 2.26, -0.38);
    this.collector = new Tube(rate, 5.48, -0.52);
    this.tail = new Tube(rate, 9.86, 0.43);
    this.runner = new Tube(rate, 1.38, -0.52);
    this.box = new Tube(rate, 3.12, 0.44);
    this.attack = 1 - Math.exp(-1 / (rate * 0.000093));
    this.decay = Math.exp(-1 / (rate * 0.0012));
    this.smooth = 1 - Math.exp(-1 / (rate * 0.00024));
    this.valve = Math.exp(-1 / (rate * 0.00051));
    this.popDecay = Math.exp(-1 / (rate * 0.0022));
  }

  noise() {
    let x = this.seed;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.seed = x;
    return x / 2147483648;
  }

  // Dedicated deterministic xorshift32 [0, 1) for stochastic spark-cut rev limiting.
  cutRand() {
    let x = this.cutSeed;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.cutSeed = x;
    return (x >>> 0) / 4294967296;
  }

  render(pipe, inlet, rpm, load) {
    for (let i = 0; i < pipe.length; i++) {
      const revs = rpm.length === 1 ? rpm[0] : rpm[i];
      const pedal = load.length === 1 ? load[0] : load[i];
      if (this.phase >= 1) {
        this.phase -= 1;
        this.cylinder = (this.cylinder + 1) & 3;
        const idle = Math.max(0, 1 - (revs - 900) / 850);
        this.speed = 1 + (0.016 + idle * 0.04 + (1 - pedal) * 0.015) * this.noise();
        // True cylinder-by-cylinder ignition-cut rev limiter ramping smoothly from
        // 7420 RPM into hard deterministic ECU cut cadence >= 7490 RPM under load.
        // Skipped firings pump raw unburned charge into the hot collector; the next
        // ignited cylinder lights it off with a crisp motorsport exhaust crack/pop.
        let ignited = true;
        if (revs > 7420 && pedal > 0.25) {
          const rT = Math.min(1, (revs - 7420) / 70);
          const softRamp = rT * rT * (3 - 2 * rT);
          const loadGate = Math.min(1, (pedal - 0.25) / 0.45);
          const hardRamp = revs >= 7490 ? Math.min(1, (revs - 7490) / 110) : 0;
          const cutProb = (0.68 * softRamp + 0.14 * hardRamp) * loadGate;
          if (this.cutRand() < cutProb) {
            ignited = false;
            this.unburned = Math.min(2.2, this.unburned + 0.58 + 0.26 * pedal);
          }
        } else if (this.unburned > 0) {
          this.unburned *= 0.4;
          if (this.unburned < 0.05) this.unburned = 0;
        }
        // The pressure front outlives the exhaust valve event. Short
        // stochastic differences between burns give the idle its cadence.
        const burnJitter = this.noise();
        if (ignited) {
          this.pressure += STRENGTH[this.cylinder] *
            (1 + (0.185 + 0.13 * idle + 0.18 * (1 - pedal)) * burnJitter);
          if (this.unburned > 0.35) {
            const popScale = Math.min(1.45, this.unburned * (0.48 + 0.44 * this.cutRand()));
            this.popEnergy = Math.min(1.85, this.popEnergy + popScale);
            this.unburned = 0;
          }
        } else {
          // Cold unignited compression pumping pulse keeps authentic 4-cyl cadence
          this.pressure += STRENGTH[this.cylinder] * 0.16;
        }
        this.tick = 1;
      }
      this.phase += revs * this.speed / (30 * this.rate);
      const a = this.noise(), b = this.noise();
      this.rush += this.smooth * (a - this.rush);
      this.pressure *= this.decay;
      this.front += this.attack * (this.pressure - this.front);
      this.popEnergy *= this.popDecay;
      const popCrack = this.popEnergy > 1e-4 ? this.popEnergy * (0.58 + 0.50 * a) * 0.44 : 0;
      const jet = this.front * (1 + (0.82 + 0.67 * (1 - pedal)) * this.rush + a * 0.14);
      const odd = this.cylinder & 1;
      const A = this.primaryA.step(odd ? 0 : jet);
      const B = this.primaryB.step(odd ? jet : 0);
      const merged = A + 0.69 * B + popCrack;
      const reflected = this.collector.step(merged);
      const gas = merged - 0.47 * reflected + 0.19 * jet;
      const tail = this.tail.step(gas);
      pipe[i] = gas + 0.43 * tail + this.rush * (0.24 - 0.11 * pedal);

      // A separate intake valve opens partway between exhaust pulses.
      // Modulate the broadband flow with valve lift, then excite the plenum.
      const x = (this.phase + 0.73) % 1;
      const lift = x * (1 - x) * (1 - x) * 6.75;
      this.flow += this.smooth * (b - this.flow);
      this.tick *= this.valve;
      const air = lift * (0.44 + 1.03 * this.flow + 0.1 * b) + 0.16 * b * this.tick;
      const runner = air - 0.76 * this.runner.step(air);
      inlet[i] = runner + 0.52 * this.box.step(runner);
    }
  }
}

if (typeof registerProcessor === "function") {
  registerProcessor("ar01-four", class extends AudioWorkletProcessor {
    static get parameterDescriptors() {
      return [
        {name:"rpm", defaultValue:900, minValue:600, maxValue:11500},
        {name:"load", defaultValue:0, minValue:0, maxValue:1},
      ];
    }
    engine = new Combustion(sampleRate);
    process(_, outputs, params) {
      this.engine.render(outputs[0][0], outputs[1][0], params.rpm, params.load);
      return true;
    }
  });
}
