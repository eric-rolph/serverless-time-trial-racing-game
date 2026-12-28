import { it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { Vector3 } from "../public/vendor/three.module.js";
import { TiresRoadSynth } from "../public/js/tires-road.js";
import { Runoff } from "../public/js/surface-geometry.js";
import { makeKerbSampler } from "../public/js/kerb-profile.js";
import { computeRoadMicroSync, smoothedCurvature } from "../public/js/track.js";
import { parseTrackBytes } from "../public/js/world-colliders.js";

it.each(["club", "gp", "rot-916936", "rot-916937"])("follows actual kerb mesh station spacing in both directions on %s", name => {
  const track = parseTrackBytes(readFileSync(new URL("../../assets/tracks/" + name + "/track.bin", import.meta.url)));
  const kappa = smoothedCurvature(track);
  const { totalLen, sCum } = computeRoadMicroSync(track, kappa);
  track.totalLength = totalLen;
  const teeth = Math.round(totalLen / .42);
  const sample = makeKerbSampler(track, kappa, new Float32Array(track.S * 6), 2, () => null);
  const map = new Runoff({ kappa, sCum });
  const out = new Float32Array(4), kerbs = new Float32Array(4);
  const wheels = Array.from({ length: 4 }, () => ({}));
  let worst = 0, count = 0;
  for (let i = 0; i < track.S; i++) {
    const j = (i+1) % track.S;
    // Include partially raised strips. GP has no full-height sections.
    if (Math.abs(.5 * (kappa[i] + kappa[j])) <= .022) continue;
    // Two rings around the middle of this segment, 18 subdivisions in track.js.
    // Hold tread height fixed to remove the saw's own vertical velocity.
    const pitch = (sCum[i+1]-sCum[i]) / 18 * teeth / totalLen;
    for (const sign of [-1, 1]) {
      const tread = u => {
        const ring = sample(i, u, sign, .01, 1);
        return ring[2].lerp(ring[3], .5);
      };
      const pos = tread(.5).toArray(), step = tread(10/18).sub(tread(8/18));
      const speed = 14, hz = speed * pitch * 2 / step.length();
      const direction = step.normalize();
      for (const w of wheels) w.pos = pos;
      for (const motion of [-speed, speed]) {
        const linVel = direction.clone().multiplyScalar(motion).toArray();
        map.sample(track, { pos, wheels, linVel }, i, null, out, kerbs, 0);
        worst = Math.max(worst, Math.abs(map.ribHz[0]/hz - 1));
        // Both wide tread rings gain the nominal height of a tooth,
        // reduced by the curvature blend on a partially raised kerb.
        const crest = sample(i, .5, sign, .02, 1);
        const root = sample(i, .5, sign, 0, 1);
        expect(map.ribDepth[0]).toBeCloseTo(crest[2].distanceTo(root[2]) / .02, 3);
        expect(map.ribSign[0]).toBe(Math.sign(motion));
        count++;
      }
    }
  }
  expect(count).toBeGreaterThan(8);
  expect(worst).toBeLessThan(.025);
});

it.each(["club", "gp", "rot-916936", "rot-916937"])("tracks oblique wheel motion on the raised mesh of %s", name => {
  const track = parseTrackBytes(readFileSync(new URL("../../assets/tracks/" + name + "/track.bin", import.meta.url)));
  const kappa = smoothedCurvature(track);
  const { totalLen, sCum } = computeRoadMicroSync(track, kappa);
  track.totalLength = totalLen;
  const cycles = Math.round(totalLen / .42) / totalLen;
  const sample = makeKerbSampler(track, kappa, new Float32Array(track.S * 6), 2, () => null);
  const map = new Runoff({ kappa, sCum }), replay = new Runoff({ kappa });
  const out = new Float32Array(4), kerbs = new Float32Array(4);
  // Locate the maximum of the actual tooth profile independently of
  // the analytic phase in the audio sampler.
  const tooth = p => .5 + .46*Math.sin(2*Math.PI*p) - .1*Math.sin(4*Math.PI*p);
  let crest = 0;
  for (let j = 1; j < 10000; j++) if (tooth(j/10000) > tooth(crest)) crest = j/10000;
  let count = 0, maxError = 0, maxPhase = 0, maxFallback = 0;
  for (let i = 0; i < track.S; i++) {
    const next = (i+1) % track.S;
    if (Math.abs(.5 * (kappa[i]+kappa[next])) <= .022) continue;
    const step = cycles * (sCum[i+1]-sCum[i]) / 18;
    for (const side of [-1, 1]) for (const j of [2, 9, 16]) {
      if (Math.abs(((18-j)*kappa[i]+j*kappa[next])/18) <= .022) continue;
      const phase = k => cycles*sCum[i] + k*step;
      const ring = k => sample(i, k/18, side, .020*tooth(phase(k)), 1);
      const middle = r => r[2].clone().lerp(r[3], .5);
      const row = ring(j), patch = middle(row);
      const across = row[3].clone().sub(row[2]).normalize();
      const chord = middle(ring(j+1)).sub(middle(ring(j-1)));
      const frequency = 17*2*step/chord.length();
      const along = chord.normalize(), normal = along.clone().cross(across).normalize().multiplyScalar(side);
      const arm = across.clone().multiplyScalar(.84).addScaledVector(along, 1.30);
      const pos = patch.clone().sub(arm).toArray(), wheels = Array(4).fill({ pos: patch.toArray() });
      for (const spin of [0, 2.4]) for (const angle of [0, 22, 45, 75, 90, 115, 180]) {
        const radians = angle*Math.PI/180, cosine = Math.cos(radians);
        const omega = normal.clone().multiplyScalar(spin);
        const vel = along.clone().multiplyScalar(17*cosine).addScaledVector(across, 17*Math.sin(radians));
        const linVel = vel.sub(omega.clone().cross(arm)).toArray();
        const state = { pos, wheels, linVel, angVel: omega.toArray() };
        for (const reader of [map, replay]) reader.sample(track, state, i, null, out, kerbs, 0);
        maxFallback = Math.max(maxFallback, Math.abs(replay.ribHz[0]-map.ribHz[0]));
        maxError = Math.max(maxError, Math.abs(map.ribHz[0]-frequency*Math.abs(cosine)));
        if (angle !== 90) {
          const delta = (phase(j)-crest)*Math.sign(cosine) - map.ribPhase[0];
          maxPhase = Math.max(maxPhase, Math.abs(delta-Math.round(delta)));
        }
        count++;
      }
    }
  }
  expect(count).toBeGreaterThan(700);
  expect(maxFallback).toBeLessThan(.001);
  expect(maxError).toBeLessThan(1);
  expect(maxPhase).toBeLessThan(.02);
});

it("keeps the entry phase continuous through the start line, with and without the renderer's table", () => {
  const n = 96, theta = 2*Math.PI / n;
  const rows = fn => Array.from({ length: n }, (_, i) => fn(i*theta));
  const track = {
    S: n, center: rows(a => [30*Math.cos(a), 0, 30*Math.sin(a)]),
    tangent: rows(a => [-Math.sin(a), 0, Math.cos(a)]), up: rows(() => [0,1,0]),
    width: rows(() => 12),
  };
  const kappa = rows(() => 1/30);
  const { sCum, totalLen } = computeRoadMicroSync(track, kappa);
  track.totalLength = totalLen;
  const map = new Runoff({ kappa, sCum }), replay = new Runoff({ kappa });
  const sample = makeKerbSampler(track, kappa, new Float32Array(n*6), 2, () => null);
  const out = new Float32Array(4), kerbs = new Float32Array(4);
  const step = (i, u, along) => {
    const pos = sample(i, u, 1, .01, 1)[3].toArray();
    const state = { pos, wheels: Array(4).fill({ pos }), linVel: [0,0,along] };
    for (const reader of [map, replay]) reader.sample(track, state, 0, null, out, kerbs, 0);
    expect(map.ribHz[0]).toBeGreaterThan(0);
    expect(replay.ribHz[0]).toBeCloseTo(map.ribHz[0], 6);
    expect(replay.ribSign[0]).toBe(0);
    expect(map.ribSign[0]).toBe(Math.sign(along));
    return map.ribPhase[0];
  };
  const before = step(n-1, .99, 17), after = step(0, .01, 17);
  expect(after-before).toBeCloseTo(.02 * Math.round(totalLen/.42) / n, 3);
  expect(step(0, .01, -17)).toBeCloseTo(1-after, 5);
  expect(step(n-1, .99, -17)).toBeCloseTo(1-before, 5);
});

it("separates banked lateral crossings from oblique, spinning and reversing wheels", () => {
  const tangent = new Vector3(0, .3, 1).normalize();
  const up = new Vector3(0, 1, -.3).normalize().applyAxisAngle(tangent, .25);
  const side = up.clone().cross(tangent);
  const rows = fn => Array.from({ length: 32 }, (_, i) => fn(i));
  const track = {
    center: rows(i => tangent.clone().multiplyScalar((i-16)*2.5).toArray()),
    tangent: rows(() => tangent.toArray()), up: rows(() => up.toArray()), width: rows(() => 12),
  };
  const map = new Runoff({ kappa: rows(() => .03) });
  const out = new Float32Array(4), kerbs = new Float32Array(4);
  const wheels = [6.5, 6.7, -6.5, -6.7].map(d => ({ pos: side.clone().multiplyScalar(d).toArray() }));
  const car = { pos: [0,0,0], wheels };
  const sample = () => map.sample(track, car, 16, null, out, kerbs, 0);
  sample();
  expect(map.ribHz[0]).toBe(-1);
  car.linVel = side.clone().multiplyScalar(20).toArray();
  sample();
  expect(Math.max(...map.ribHz)).toBeLessThan(.001);
  car.linVel = side.clone().multiplyScalar(8).addScaledVector(tangent, 6).toArray();
  car.angVel = up.clone().multiplyScalar(2).toArray();
  sample();
  for (const [i, d] of [6.5, 6.7, -6.5, -6.7].entries()) {
    expect(map.ribHz[i]).toBeCloseTo(Math.abs(6 - d*2)/.42, 4);
  }
  wheels[2].pos = side.clone().multiplyScalar(-7.22).toArray();
  sample();
  expect(map.ribHz[2]).toBe(0);
  car.angVel = [0,0,0];
  for (const [i,d] of [6.08, 6.5, -6.98, -7.22].entries()) {
    wheels[i].pos = side.clone().multiplyScalar(d).toArray();
  }
  sample();
  for (const [i,amount] of [.5,1,.5,0].entries()) {
    expect(map.ribDepth[i]).toBeCloseTo(amount, 4);
  }
  for (const i of [0,1,2]) expect(map.ribHz[i]).toBeCloseTo(6/.42, 4);
  expect(map.ribHz[3]).toBe(0);
  track.bytes = Uint8Array.of(84,82,75,49,1);
  sample();
  expect([...map.ribDepth]).toEqual([1,1,1,0]);
  for (const i of [0,1,2]) expect(map.ribHz[i]).toBeCloseTo(2*6/2.5, 4);
  expect(map.ribHz[3]).toBe(0);
});

it.each([29400,32000])("keeps measured tooth timing as the same corner compresses or rebounds at %d Hz", rate => {
  const trial = (wheel, compression, pressure = 1, other = 0) => {
    const synth = new TiresRoadSynth(rate);
    synth.spS = 14;
    const props = { speed:[14] };
    for (const name of ["FL","FR","RL","RR"]) {
      props["kerb"+name] = [name === wheel ? .85 : 0];
      props["ribHz"+name] = [32];
      props["ribStart"+name] = [.62];
      props["load"+name] = [name === wheel ? pressure : 1];
      props["dComp"+name] = [name === wheel ? compression : other];
    }
    const hits = [], seed = synth["rib"+wheel], draw = seed.rand01.bind(seed);
    const side = wheel[1], axle = wheel[0], band = synth["kerb"+(axle === "F" ? "Front" : "Rear")+"Drum"+side];
    const process = band.stepUnitBP.bind(band);
    let index = 0, fresh = false;
    seed.rand01 = () => { fresh = true; return draw(); };
    band.stepUnitBP = v => {
      if (fresh) hits.push([index, synth["kerbImp"+side+axle]]);
      ++index;
      fresh = false;
      return process(v);
    };
    synth.render(...Array.from({ length: 4 }, () => new Float32Array(rate/4)), props);
    return hits;
  };
  for (const wheel of ["FL","FR","RL","RR"]) {
    const steady = trial(wheel, 0);
    expect(steady).toHaveLength(8);
    expect(trial(wheel, 0, 1, .4)).toEqual(steady);
    for (const [motion,load,limit] of [[.18,1,1.15],[-.18,1,.85],[0,.3,.90]]) {
      const hits = trial(wheel, motion, load);
      expect(hits.map(v => v[0])).toEqual(steady.map(v => v[0]));
      for (const [i,[,impulse]] of hits.entries()) {
        const ratio = impulse / steady[i][1];
        if (limit > 1) expect(ratio).toBeGreaterThan(limit);
        else expect(ratio).toBeLessThan(limit);
      }
    }
  }
});

it.each([29400,32000])("strikes each wheel at its own projected frequency without a second Doppler shift at %d Hz", rate => {
  const synth = new TiresRoadSynth(rate);
  synth.spS = 27;
  const params = { speed: [27], doppler: [1.3] };
  const corners = ["FL", "FR", "RL", "RR"], hz = [0, 11, 31, 52];
  const strikes = [0, 0, 0, 0];
  for (const [i, corner] of corners.entries()) {
    params["kerb"+corner] = [.9];
    params["ribHz"+corner] = [hz[i]];
    const key = "kerbSnap"+corner[1]+corner[0];
    let prev = 0;
    Object.defineProperty(synth, key, { get: () => prev, set(v) {
      if (v > prev + .1) strikes[i]++;
      prev = v;
    } });
  }
  synth.render(...Array.from({ length: 4 }, () => new Float32Array(rate+1)), params);
  expect(strikes).toEqual(hz);
});

it.each([29400,32000])("keeps rain and road texture unchanged when a tyre crosses different ribs at %d Hz", rate => {
  // Same movement and weather. Vary only the wheel's projected tooth
  // rate. It must not consume the next drop or re-time asphalt chatter.
  const run = hz => {
    const synth = new TiresRoadSynth(rate);
    synth.spS = 25;
    synth.wetS = 1;
    const output = Array.from({ length: 4 }, () => new Float32Array(Math.round(.3*rate)));
    const road = { speed: [25], wetness: [1], kerbFL: [0], kerbFR: [0], kerbRL: [0], kerbRR: [0] };
    synth.render(...output, { ...road, kerbFL: [.9], kerbRR: [.9], ribHzFL: [hz], ribHzRR: [hz] });
    const pulse = synth.kerbImpLF + synth.kerbImpRR;
    synth.render(...output, road);
    return { pulse, rain: [synth.rainPhL, synth.rainPhR], road: [synth.asphMicroPhL, synth.asphMicroPhR] };
  };
  const lateral = run(0), glancing = run(37);
  expect(lateral.pulse).toBe(0);
  expect(glancing.pulse).toBeGreaterThan(0);
  expect(glancing.rain).toEqual(lateral.rain);
  expect(glancing.road).toEqual(lateral.road);
});

// Isolate the kerb from the same seeded moving road, including tyre load.
// First differences give the brief slap more weight than the tub resonance.
function strike(rate, wheel, load, otherLoad = 1, wet = 0, loose = false) {
  const left = wheel.endsWith("L"), speed = 14, n = Math.round(rate * .26);
  const p = {
    speed: [speed], wetness: [wet], surfFL: [0], surfFR: [0], surfRL: [0], surfRR: [0],
    kerbFL: [0], kerbFR: [0], kerbRL: [0], kerbRR: [0],
    loadFL: [otherLoad], loadFR: [otherLoad], loadRL: [otherLoad], loadRR: [otherLoad],
  };
  p["load" + wheel] = [load];
  if (loose) {
    p[left ? "surfFR" : "surfFL"] = [2];
    p[left ? "surfRR" : "surfRL"] = [2];
  }
  const read = active => {
    const synth = new TiresRoadSynth(rate);
    synth.spS = speed;
    synth.wetS = wet;
    const out = Array.from({ length: 4 }, () => new Float32Array(n));
    // Tap the excitation before the filter removes its positive bias.
    // A periodic knock has a larger mean relative to fluttering noise.
    const filter = left ? synth.kerbEdgeL : synth.kerbEdgeR;
    const step = filter.stepUnitBP.bind(filter);
    let sum = 0, energy = 0;
    filter.stepUnitBP = x => {
      sum += x;
      energy += x * x;
      return step(x);
    };
    synth.render(...out, { ...p, ["kerb" + wheel]: [active] });
    return { near: out[left ? 2 : 3], far: out[left ? 3 : 2], bias: energy ? sum / Math.sqrt(n * energy) : 0 };
  };
  const hit = read(.8), road = read(0);
  let previous = 0, edge = 0, near = 0, far = 0;
  for (let i = 0; i < n; i++) {
    const delta = hit.near[i] - road.near[i];
    edge += (delta - previous) ** 2;
    near += delta ** 2;
    far += (hit.far[i] - road.far[i]) ** 2;
    previous = delta;
  }
  return { attack: Math.sqrt(edge / n), side: Math.sqrt(near / far), bias: hit.bias };
}

it.each([44100, 48000])("scales the kerb edge with the contacting wheel at %d Hz", rate => {
  for (const wheel of ["FL", "FR", "RL", "RR"]) {
    const light = strike(rate, wheel, .2);
    const loaded = strike(rate, wheel, 1.2);
    const shifted = strike(rate, wheel, 1.2, .2);
    expect(light.attack).toBeGreaterThan(0);
    expect(loaded.attack).toBeGreaterThan(1.3 * light.attack);
    expect(loaded.side).toBeGreaterThan(4);
    expect(Math.abs(shifted.attack / loaded.attack - 1)).toBeLessThan(.02);
  }
});

it.each([44100, 48000])("preserves the wet edge and eases repeated knocks on mixed ground at %d Hz", rate => {
  for (const wheel of ["FL", "RR"]) {
    const dry = strike(rate, wheel, 1.2);
    const rain = strike(rate, wheel, 1.2, 1, 1);
    const mixed = strike(rate, wheel, 1.2, 1, 1, true);
    expect(rain.attack).toBeGreaterThan(dry.attack);
    expect(mixed.bias).toBeGreaterThan(0);
    expect(mixed.bias).toBeLessThan(.85 * rain.bias);
    expect(mixed.attack).toBeGreaterThan(.75 * rain.attack);
  }
});

// The body input is separate from tyre noise, damper thumps and the hard
// tick on top. Measure the low note where repeated 42 cm strikes excite
// the front and rear resonances. Change one corner's compression at a time.
function bodyTone(rate, wheel, rise, otherRise = 0) {
  const front = wheel.startsWith("F"), side = wheel[1], hz = 31;
  const synth = new TiresRoadSynth(rate), speed = hz * .42;
  synth.spS = speed;
  const p = { speed: [speed] };
  for (const name of ["FL", "FR", "RL", "RR"]) {
    p["kerb" + name] = [name === wheel ? .8 : 0];
    p["dComp" + name] = [name === wheel ? rise : otherRise];
  }
  const band = synth[(front ? "kerbFrontDrum" : "kerbRearDrum") + side];
  const filter = band.stepUnitBP.bind(band);
  const step = 2 * Math.PI * hz * (front ? 3 : 2) / rate;
  let i = 0, real = 0, imaginary = 0;
  band.stepUnitBP = x => {
    const y = filter(x), phase = step * i++;
    real += y * Math.cos(phase);
    imaginary += y * Math.sin(phase);
    return y;
  };
  const n = Math.round(.4 * rate);
  synth.render(...Array.from({ length: 4 }, () => new Float32Array(n)), p);
  return 2 * Math.hypot(real, imaginary) / n;
}

it.each([44100, 48000])("lets suspension compression change only the striking corner's low note at %d Hz", rate => {
  // The worklet runs the synth at two thirds of these card rates.
  const internal = rate * 2 / 3;
  for (const wheel of ["FL", "FR", "RL", "RR"]) {
    const steady = bodyTone(internal, wheel, 0);
    const loading = bodyTone(internal, wheel, .18);
    const strike = bodyTone(internal, wheel, .36);
    expect(steady).toBeGreaterThan(0);
    expect(loading).toBeGreaterThan(steady);
    expect(strike).toBeGreaterThan(loading);
    expect(strike).toBeGreaterThan(1.5 * steady);
    expect(bodyTone(internal, wheel, 0, .36)).toBeCloseTo(steady, 5);
    expect(bodyTone(internal, wheel, -.36)).toBeCloseTo(steady, 5);
  }
});
