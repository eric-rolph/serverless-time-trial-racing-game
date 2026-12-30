// Loaded after audio unlock. Native nodes work with or without the road worklet.
// Low band, grain band, strength, grain share, repeating ridge pitch (m), loose share.
const beds = {
  freshAsphalt: [190, 1850, .044, .44, 0, 0],
  oldAsphalt: [340, 1190, .072, .55, 0, .04],
  coarseAsphalt: [440, 2700, .098, .68, 0, .08],
  concrete: [275, 980, .084, .39, 4.8, 0],
  paint: [600, 3450, .073, .55, 0, 0],
  flatKerb: [460, 1770, .093, .4, 0, 0],
  rampedKerb: [146, 790, .16, .32, 0, 0],
  rumbleKerb: [108, 1510, .14, .34, .42, 0],
  sausageKerb: [88, 480, .19, .42, 0, 0],
  artificialTurf: [530, 2400, .11, .47, .084, 0],
  grass: [265, 890, .13, .65, 0, .21],
  gravel: [470, 3150, .145, .68, 0, 1],
  sand: [185, 1490, .134, .46, 0, .82],
  dirt: [236, 720, .152, .6, 0, .56],
  pavedRunoff: [210, 2270, .078, .4, 2.9, .08],
  abrasiveRunoff: [490, 3900, .136, .75, 0, .32],
};
export const materials = Object.keys(beds);
const unit = n => Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0;
const travel = speed => Math.min(125, Math.abs(speed || 0));
const aliases = { road: "freshAsphalt", kerb: "rumbleKerb", 0: "freshAsphalt", 1: "rumbleKerb", 2: "grass" };
function materialName(value) {
  if (Object.hasOwn(beds, value)) return value;
  return Object.hasOwn(aliases, value) ? aliases[value] : "freshAsphalt";
}
export function surface({material, speed, load, slip, looseness, wetness, side}, out = {}) {
  const id = materialName(material);
  const [body, grit, strength, high, pitch, loose] = beds[id];
  const v = travel(speed), pace = Math.sqrt(v / 55), wet = unit(wetness), slide = unit(slip);
  const pressure = Math.sqrt(unit(load / 3200)) * unit((v - .6) / 4);
  out.material = id;
  out.pan = unit((side + 1) / 2) * 2 - 1;
  out.loose = looseness == null ? loose : unit(looseness);
  out.body = body * (.66 + .48 * pace);
  out.grit = grit * (.61 + .52 * pace + .16 * slide) * (1 - .41 * wet * out.loose);
  out.level = strength * pressure * (.44 + .64 * pace) * (1 + .28 * slide);
  out.high = high * (1 - .36 * wet) * (.92 + .24 * out.loose);
  out.hz = pitch ? v / pitch : 0;
  return out;
}

function target(p, v, t, tau = .021) {
  p.setTargetAtTime(v, t, tau);
}

// Two independent filtered paths share one offset in the game's seeded noise.
// Gain before pan keeps the same energy on either shoulder.
class Grain {
  constructor(ctx, dest, buffer, offset) {
    const src = ctx.createBufferSource();
    src.loop = true;
    src.buffer = buffer;
    this.pan = ctx.createStereoPanner();
    this.pan.connect(dest);
    this.bands = [0, 1].map(i => {
      const filter = ctx.createBiquadFilter(), gain = ctx.createGain();
      filter.type = "bandpass";
      filter.Q.value = i ? .84 : 1.4;
      gain.gain.value = 0;
      src.connect(filter).connect(gain).connect(this.pan);
      return {hz: filter.frequency, level: gain.gain};
    });
    src.start(0, offset % buffer.duration);
    this.source = src;
  }
  play(x, t, gain) {
    if (!x.level || !gain) return this.quiet(t);
    this.live = true;
    target(this.pan.pan, x.pan, t);
    const low = this.bands[0], high = this.bands[1];
    target(low.hz, x.body, t);
    target(high.hz, x.grit, t);
    target(low.level, gain * x.level * (1 - .6 * x.high), t);
    target(high.level, gain * x.level * x.high, t);
  }
  quiet(t) {
    if (this.live) for (const b of this.bands) target(b.level, 0, t, .009);
    this.live = false;
  }
}

export class Detail {
  constructor(audio) {
    this.a = audio;
    this.wheels = Array.from({length:4}, (_, c) => ({
      seed: 17243 + c*173, input:{}, bed:{}, carried:0, next:0, joint:0,
    }));
  }
  clear() {
    const t = this.a.ctx.currentTime;
    for (const w of this.wheels) {
      w.road?.quiet(t);
      w.carried = w.next = w.joint = 0;
      w.last = null;
    }
    this.tick = null;
  }
  map(c, i, wheel, extras, sim, contact, kerbGain) {
    const a = this.a, g = a.surfaces;
    const value = extras?.materials?.[i] ?? wheel.surfaceMaterial ?? sim?.tireMaterial?.(i);
    const id = this.wheels[c].explicit = value == null ? null : materialName(value);
    if (!id || !contact) return;
    const edge = id === "rumbleKerb";
    g.kerb[c] = edge ? 1 : 0;
    a._kerbHit[c] = edge ? kerbGain : 0;
    g.grit[c] = id === "gravel" ? 1 : 0;
    g.paving[c] = id === "pavedRunoff" || id === "abrasiveRunoff" ? 1 : 0;
    g.off[c] = g.paving[c] || g.grit[c] || id === "grass" ? 1 : 0;
  }
  wheel(c, x, t, dt, rate, mix) {
    const w = this.wheels[c], a = this.a, b = surface(x, w.bed);
    if (!w.road && b.level) w.road = new Grain(a.ctx, a.channels.road, a.noiseBuf, c * 1.017);
    w.road?.play(b, t, mix);
    const m = b.material;
    const rubble = m === "gravel" || m === "dirt" || m === "abrasiveRunoff";
    if (b.level && rubble) w.carried = Math.max(w.carried, b.loose);
    else w.carried *= Math.exp(-dt * (1.15 + travel(x.speed) * .023));
    if (b.level && w.last && w.last !== m && (m === "sausageKerb" || m === "rampedKerb")) {
      const tall = m === "sausageKerb";
      a.burst(tall ? 102 : 169, b.level * mix * (tall ? 2.4 : 1.4), tall ? .115 : .063, 1.6, 0, a.roadStereo[c%2]);
    }
    // Kerb teeth in the base graph already follow actual travel direction.
    if (b.level && b.hz && b.hz < 34 && m !== "rumbleKerb" && t >= w.joint) {
      a.burst(170, b.level * mix, .042, 1.3, 0, a.roadStereo[c%2]);
      w.joint = t + 1 / (b.hz * rate);
    }
    if (b.level && w.carried > .045 && t >= w.next) {
      w.seed = Math.imul(w.seed, 1664525) + 1013904223 >>> 0;
      const u = w.seed / 4294967296;
      const gain = .16 * mix * w.carried * (.4 + u) * unit(x.speed / 12);
      const dest = a.roadStereo[c%2];
      a.burst(1620 + 3050*u, gain, .012 + .009*u, 2.3, 0, dest);
      a.burst(408 + 414*u, gain*.8, .037, 2, .004, dest);
      w.next = t + (.048 + .19*u) / ((.4 + w.carried) * rate);
    }
    w.last = b.level ? m : null;
  }
  drive(state, order, sim, extras, speed, wet, dt, rate, cockpit, tv) {
    const a = this.a, g = a.surfaces, t = a.ctx.currentTime;
    if (!a.noiseBuf || !a.ctx.createStereoPanner) return;
    if (this.tick != null && (state.tick < this.tick || state.tick - this.tick > 100)) this.clear();
    this.tick = state.tick;
    const mix = (cockpit ? 1 : tv ? .32 : .72) * (a._radioDuckActive ? .67 : 1);
    for (let c=0; c<4; ++c) {
      const i = order?.[c] ?? c, x = this.wheels[c].input;
      x.material = this.wheels[c].explicit ??
        (a._kerbHit[c] || g.kerb[c] ? (a._onKerb[i] > 0 && a._onKerb[i] <= .45 ? "flatKerb" : "rumbleKerb")
          : g.off[c] > .03 ? (g.paving[c] > .5 ? "pavedRunoff" : g.grit[c] > .5 ? "gravel" : g.map?.desert ? "sand" : "grass")
          : "freshAsphalt");
      x.speed = speed;
      x.load = a._cornerLoads[c] * (c < 2 ? 1850 : 2100);
      x.slip = a._cornerSlips[c];
      x.looseness = extras?.looseness?.[i];
      x.wetness = wet;
      x.side = (c%2 ? 1 : -1) * (tv ? .13 : .77);
      this.wheel(c, x, t, dt * rate, rate, mix);
    }
  }
}
