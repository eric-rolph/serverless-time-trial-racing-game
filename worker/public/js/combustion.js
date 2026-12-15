// AR-01 four-stroke inline four. Runs at audio rate, with no per-sample
// allocation. These acoustic delays and pulse shapes are voiced for this car.
// A tube returns a damped reflection. Time of flight stays fixed as revs rise.
class Tube {
  constructor(rate, ms, reflection) {
    this.line = new Float32Array(Math.round(rate * ms / 1000));
    this.reflection = reflection;
    this.i = this.loss = 0;
  }

  step(pressure) {
    const wave = this.line[this.i];
    this.loss += 0.39 * (wave - this.loss);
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
    this.phase = 1;
    this.cylinder = 3;
    this.speed = 1;
    this.pressure = this.front = this.flow = this.rush = this.tick = 0;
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
  }

  noise() {
    let x = this.seed;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.seed = x;
    return x / 2147483648;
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
        // The pressure front outlives the exhaust valve event. Short
        // stochastic differences between burns give the idle its cadence.
        this.pressure += STRENGTH[this.cylinder] *
          (1 + (0.185 + 0.13 * idle + 0.18 * (1 - pedal)) * this.noise());
        this.tick = 1;
      }
      this.phase += revs * this.speed / (30 * this.rate);
      const a = this.noise(), b = this.noise();
      this.rush += this.smooth * (a - this.rush);
      this.pressure *= this.decay;
      this.front += this.attack * (this.pressure - this.front);
      const jet = this.front * (1 + (0.82 + 0.67 * (1 - pedal)) * this.rush + a * 0.14);
      const odd = this.cylinder & 1;
      const A = this.primaryA.step(odd ? 0 : jet);
      const B = this.primaryB.step(odd ? jet : 0);
      const merged = A + 0.69 * B;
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
