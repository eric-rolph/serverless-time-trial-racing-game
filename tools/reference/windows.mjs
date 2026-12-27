// Windowed, derived values only. Both observers use the same ten 20 ms
// baseline bins and twenty 20 ms final bins. Roll and pitch describe chassis
// travel. A different motion ratio can change them even at identical loads.
import assert from "node:assert/strict";

const mean = values => values.reduce((a, b) => a + b, 0) / values.length;
const round = x => Math.round(x * 1e6) / 1e6 || 0;
const span = (rows, key) => rows.map(row => row[key]);

// Use the same interpolated speed crossing as distanceM. Tick 0 is the
// final pre-roll command. The first action row is the command at tick 1.
// Integrate the piecewise-linear pedal signal, including both partial cells.
// The integral is fraction-seconds of input, not mechanical brake impulse.
export function brakeWindow(entry, action, fromTick, toTick, hz) {
  assert(Number.isInteger(hz) && hz > 0 && fromTick >= 0 && toTick <= action.length &&
    toTick - fromTick >= hz / 5, "Need 200 ms after the entry crossing before exit");
  const pedal = i => (i ? action[i-1] : entry).brake01;
  const stop = fromTick + hz / 5;
  let atEntry, area = 0;
  for (let i = Math.floor(fromTick); i < stop; i++) {
    const a = Math.max(0, fromTick-i), b = Math.min(1, stop-i);
    const p = pedal(i), q = pedal(i+1);
    assert([p, q].every(x => Number.isFinite(x) && x >= 0 && x <= 1), "Invalid pedal sample");
    atEntry ??= p + (q-p)*a;
    area += (b-a) * (p + (q-p)*(a+b)/2);
  }
  return { brakeLeadS: round(fromTick / hz), brakeAtEntry01: round(atEntry),
    brakeIntegral200msS: round(area / hz) };
}

export function observe(input, baseline, action, hz) {
  const n = hz / 50;
  assert(Number.isInteger(n) && n > 0 && baseline.length === 10*n, "Need 200 ms of pre-roll");
  if (input.kind === "bump") return null;
  assert(action.length >= 25*n, "Need 500 ms of action");
  const turn = input.kind === "steer";
  const held = action.slice(Math.max(0, Math.ceil(input.rampS * hz) - 1));
  assert(held.length && held.every(p => p.forwardMps > 0), "Unstable entry");
  const sign = turn ? Math.sign(input.roadWheelDeg) : 1;
  const q = { endKmh: action.at(-1).speedKmh, meanKmh: mean(span(action.slice(-25*n), "speedKmh")) };
  if (turn) {
    const wheel = span(held, "roadWheelDeg");
    q.minDeg = Math.min(...wheel);
    q.maxDeg = Math.max(...wheel);
    q.rmsErrorDeg = Math.sqrt(mean(wheel.map(x => (x - input.roadWheelDeg)**2)));
    // Use exactly the same winning acceleration interval as peak200.
    let best = 0, sum = 0, index = 0;
    for (let i = 0; i < action.length; i++) {
      sum += action[i].leftG;
      if (i >= 10*n) sum -= action[i-10*n].leftG;
      if (i+1 >= 10*n && Math.abs(sum) > Math.abs(best)) {
        best = sum; index = i+1-10*n;
      }
    }
    q.peakSpeedKmh = mean(span(action.slice(index, index+10*n), "speedKmh"));
    assert(sign * best > 0 && held.every(p => sign*p.yawDegS >= -.25 && sign*p.leftG >= -.025),
      "Direction reversal while holding steering");
  }
  function bins(data, count) {
    const out = [];
    for (let i = data.length - n*count; i < data.length; i += n) {
      const rows = data.slice(i, i+n);
      out.push([0, 1, 2, 3].map(j => mean(rows.map(p => p.compressionMm[j]))));
    }
    return out;
  }
  // Omit the travel diagnostic if the brake ramp overlaps its 400 ms window.
  if (action.length - 20*n >= Math.ceil(input.rampS * hz - 1e-8)) {
    const pre = bins(baseline, 10), final = bins(action, 20);
    const d = [0, 1, 2, 3].map(j => mean(span(final, j)) - mean(span(pre, j)));
    q.frontRollMm = sign * (d[1] - d[0]);
    q.rearRollMm = sign * (d[3] - d[2]);
    q.pitchMm = (d[0] + d[1] - d[2] - d[3]) / 2;
  }
  for (const key of Object.keys(q)) {
    assert(Number.isFinite(q[key]), "Missing channel " + key); q[key] = round(q[key]);
  }
  return q;
}
