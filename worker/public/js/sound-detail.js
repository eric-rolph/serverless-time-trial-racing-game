import {Field} from "./sound-field.js";
import {FieldVoice} from "./field-sound.js";
import {materialOf} from "./surface-map.js";

const STONE_FLOOR = .045;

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
  sand: [175, 1910, .24, .51, 0, .82],
  dirt: [323, 962, .24, .62, 0, .56],
  pavedRunoff: [210, 2270, .078, .4, 2.9, .08],
  abrasiveRunoff: [490, 3900, .136, .75, 0, .32],
  polishedAsphalt: [158, 4170, .049, .67, 0, 0],
  grassGrid: [226, 1650, .15, .62, .36, .18],
  cobbles: [365, 1360, .194, .46, .12, .035],
  metal: [855, 4760, .10, .55, 0, 0],
};
export const materials = Object.keys(beds);
const unit = n => Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0;
const travel = speed => Math.min(125, Math.abs(speed || 0));
const aliases = {
  road:"freshAsphalt", 0:"freshAsphalt", 1:"rumbleKerb", 2:"grass",
  asphalt:"oldAsphalt", "asphalt-new":"freshAsphalt", "asphalt-coarse":"coarseAsphalt",
  "asphalt-polished":"polishedAsphalt", "paint-road":"paint", turf:"artificialTurf", "grass-grid":"grassGrid",
  "run-off":"pavedRunoff", "run-off-abrasive":"abrasiveRunoff", kerb:"rumbleKerb",
  "kerb-flat":"flatKerb", "kerb-ramped":"rampedKerb", "kerb-rumble":"rumbleKerb", "kerb-sausage":"sausageKerb",
};
const missing = new Set();
// What the kernel reports under a tyre on a circuit with a surface map (feature bit 1): a row of the materials table
// and the kind of a kerb. Without a map it answers 0 for every wheel, which says nothing: then the older answer of
// road, kerb or grass stands.
const grounds = new Map();
function mapped(sim, i) {
  if (!((sim?.features?.() ?? 0) & 2)) return null;
  const code = sim.tireMaterial?.(i);
  if (code == null) return null;
  if (!grounds.has(code)) { const row = materialOf(code); grounds.set(code, materialName(row.name, row.kind)); }
  return grounds.get(code);
}
function materialName(value, kerb) {
  if (value == null) return "oldAsphalt";
  if (value === "kerb" && kerb) value = "kerb-" + kerb;
  if (Object.hasOwn(beds, value)) return value;
  if (Object.hasOwn(aliases, value)) return aliases[value];
  if (!missing.has(value)) {
    missing.add(value);
    console.warn("Unknown tyre material, using asphalt", value);
  }
  return "oldAsphalt";
}
export function surface({material, kerb, stepMm, speed, load, slip, looseness, wetness, side}, out = {}) {
  const id = materialName(material,kerb);
  const [body, grit, strength, high, pitch, loose] = beds[id];
  const v = travel(speed), pace = Math.sqrt(v / 55), wet = unit(wetness), slide = unit(slip);
  const pressure = Math.sqrt(unit(load / 3200)) * unit((v - .6) / 4);
  out.material = id;
  out.stepMm = id === "cobbles" ? 6 : id === "metal" ? (Number.isFinite(stepMm) ? Math.max(3,Math.min(5,stepMm)) : 4) : 0;
  out.pan = Number.isFinite(side) ? unit((side + 1) / 2) * 2 - 1 : 0;
  out.loose = looseness == null ? loose : unit(looseness);
  out.body = body * (.66 + .48 * pace);
  out.grit = grit * (.61 + .52 * pace + .16 * slide) * (1 - .41 * wet * out.loose);
  out.level = strength * pressure * (.44 + .64 * pace) * (1 + .28 * slide);
  out.high = high * (1 - .36 * wet) * (.92 + .24 * out.loose);
  out.hz = pitch ? v / pitch : 0;
  return out;
}

function target(p, v, t, tau = .021) {
  if (p._detail === v || (v !== 0 && Math.abs(v-p._detail) < .004*Math.abs(v))) return;
  p._detail = v;
  p.setTargetAtTime(v, t, tau);
}

// Build the filter before the next stone if the browser has time.
// Starting a tap never waits for an idle task.
function tapPath(grain, band, dest, ctx, q) {
  const taps = grain.taps ??= [];
  let voice = taps[band];
  if (!voice) {
    const gate = ctx.createGain(), filter = ctx.createBiquadFilter();
    gate.gain.value = 0;
    filter.type = "bandpass";
    filter.Q.value = q;
    grain.source.connect(gate).connect(filter).connect(dest);
    voice = taps[band] = {gate, filter, end: 0};
  }
  return voice;
}

// A stone or drop borrows the continuous noise under that wheel or rain
// bed. Each band keeps one independent envelope, including delayed taps.
function tap(a, grain, band, dest, t, hz, peak, duration, q, delay = 0) {
  if (!(peak > .0002)) return;
  if (!grain?.live) return a.burst(hz, peak, duration, q, delay, dest);
  const voice = tapPath(grain, band, dest, a.ctx, q);
  const level = voice.gate.gain, start = t + delay;
  if (start < voice.end) voice.filter.frequency.cancelScheduledValues(start);
  voice.filter.frequency.setValueAtTime(hz, start);
  if (start < voice.end && level.cancelAndHoldAtTime) level.cancelAndHoldAtTime(start);
  else {
    if (start < voice.end) level.cancelScheduledValues(start);
    level.setValueAtTime(0, start);
  }
  level.linearRampToValueAtTime(peak, start + .002);
  level.exponentialRampToValueAtTime(.0001, start + duration);
  level.setValueAtTime(0, start + duration + .001);
  voice.end = start + duration + .001;
}

// The relief pattern is common to every wheel. Each source still uses
// its own phase, pitch and depth. Generate the punch only once.
const patterns = new WeakMap();
function ridgedSurface(ctx) {
  let buffer = patterns.get(ctx);
  if (buffer) return buffer;
  buffer = ctx.createBuffer(1, 64*480, 48000);
  const data = buffer.getChannelData(0), strike = new Float32Array(224);
  for (let j=0; j<strike.length; j++) strike[j] = Math.sin(Math.PI*j/112)*Math.exp(-j/94);
  for (let i=0; i<64; i++) {
    const start = i*480+Math.floor(38+35*Math.sin(i*13.9));
    const force = .63+.24*Math.cos(i*8.13)+.11*Math.sin(i*5.29);
    for (let j=0; j<strike.length; j++) data[start+j] = force * strike[j];
  }
  patterns.set(ctx,buffer);
  return buffer;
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
      return {hz: filter.frequency, level: gain.gain, q: filter.Q};
    });
    this.source = src;
    this.started = false;
    this.sourceOffset = offset;
  }
  ridges(ctx, hz, depth, t) {
    if (!this.ridge && !hz) return;
    if (!this.ridge) {
      // One block per cycle. A small variation of height and spacing
      // avoids turning the row into a pitched note. The tub rings at its
      // own frequency even as the wheel speeds up over the joints.
      const seq = ctx.createBufferSource(), drive = ctx.createGain();
      const body = ctx.createBiquadFilter();
      body.type = "lowpass";
      body.frequency.value = 870;
      body.Q.value = 1.15;
      seq.buffer = ridgedSurface(ctx);
      seq.loop=true;
      drive.gain.value = 0;
      seq.connect(body).connect(drive).connect(this.pan);
      seq.start(t,this.sourceOffset%.64);
      this.ridge = {src:seq,hz:seq.playbackRate,depth:drive.gain};
    }
    if (hz) target(this.ridge.hz, hz/100, t, .009);
    target(this.ridge.depth, hz ? depth : 0, t, .009);
  }
  play(x, t, gain) {
    this.bed(t, x.pan, x.body, x.grit, x.level * gain, x.high);
  }
  bed(t, pan, body, grit, volume, top) {
    if (!volume) return this.quiet(t);
    if (!this.started) {
      this.source.start(0, this.sourceOffset % (this.source.buffer.duration || 1));
      this.started = true;
    }
    this.live = true;
    target(this.pan.pan, pan, t);
    const low = this.bands[0], high = this.bands[1];
    target(low.hz, body, t);
    target(high.hz, grit, t);
    target(low.level, volume * (1 - .6 * top), t);
    target(high.level, volume * top, t);
  }
  release(t) {
    this.quiet(t);
    if (this.started) this.source.stop(t+.06);
    else { this.pan.disconnect(); this.source.disconnect(); }
    this.ridge?.src.stop(t+.06);
  }
  clearTaps() {
    for (const v of this.taps) if (v) {
      // Disconnecting while scheduling an offline replay would also
      // erase all its earlier taps before the first block is rendered.
      if (this.source.context?.startRendering) {
        v.gate.gain.cancelScheduledValues(this.source.context.currentTime);
        v.gate.gain.setValueAtTime(0,this.source.context.currentTime);
        continue;
      }
      this.source.disconnect(v.gate);
      v.gate.disconnect();
      v.filter.disconnect();
    }
    this.taps = null;
  }
  quiet(t) {
    if (this.taps) this.clearTaps();
    if (this.ridge) target(this.ridge.depth, 0, t, .009);
    if (this.live) for (const b of this.bands) target(b.level, 0, t, .009);
    this.live = false;
  }
}

export class Detail {
  constructor(audio) {
    this.a = audio;
    this.field = new Field(audio);
    // Start optional downloads between pictures. Grip synthesis stays
    // immediate while the browser makes room for background network work.
    if (globalThis.scheduler?.postTask) {
      const ctx = audio.ctx;
      const get = (url,init)=>scheduler.postTask(async()=>{
        const res = await fetch(url,init);
        if (res.ok && !init.signal?.aborted && audio.ctx === ctx && url.includes("/surfaces/"))
          this.prepareRoad(url);
        return res;
      },{priority:"background",signal:init.signal});
      for (const recordings of [audio.surfaces,audio.contacts])
        if (recordings && !recordings.options) recordings.options = {get};
      // The first wet bend can bring in four tyres and five weather
      // layers in one picture. Build at most one idle graph per task.
      if (ctx?.createBufferSource && !ctx.startRendering && !globalThis.navigator?.connection?.saveData) {
        for (let i=0; i<9; i++) scheduler.postTask(()=>{
          if (audio.ctx === ctx) this.prepareGrain(i);
        },{priority:"background"}).catch(()=>{});
      }
    }
    this.controls = new Cockpit(audio, this.field);
    this.motion = new Motion(audio);
    this.sky = new Sky(audio, this.field);
    this.sky.reset(audio.ctx?.currentTime ?? 0);
    this.wheels = Array.from({length:4}, (_, c) => ({
      seed: 17243 + c*173, input:{}, bed:{}, patch:{}, ripple:0, carried:0, next:0, joint:0,
    }));
  }
  // Once a tyre has locked or spun, passing back through the warning
  // band is a recovery. Do not bring back the full warning a second
  // time. Another wheel starting to slip still takes priority.
  tyreGain(excess,t) {
    const a=this.a;
    let until=0, fresh=false;
    for (let c=0;c<4;c++) {
      const w=this.wheels[c];
      const cue=a._cornerBite[c]>.04 || a._cornerPreLocks[c]>.04;
      if (!a._cornerLoads[c]) {
        w.settleUntil=w.cueUntil=0;
        w.driven=false;
      }
      else if (a._cornerLocks[c]>.28 || (c>=2 && w.input.spin>.22)) {
        w.driven = c>=2 && w.input.spin>.22;
        w.settleUntil=t+(w.driven ? .45 : .28);
        w.cueUntil=0;
      } else if (w.driven && a._cornerPreLocks[c]>.04) {
        // A change from positive slip to brake slip is a new event,
        // even if the corner is still loaded laterally.
        w.driven=false;
        w.settleUntil=0;
        w.cueUntil=t+.32;
      } else if (cue && !w.cue && !(w.settleUntil>t)) w.cueUntil=t+.32;
      // Slip ratio falls as the driver lifts. Keep the old contact
      // engaged until the tyre rolls, without restarting its warning.
      w.input.unwind=w.driven ? unit((w.settleUntil-t)/.23) : 0;
      w.cue=cue;
      if (cue && w.cueUntil>t) fresh=true;
      if (w.settleUntil>until) until=w.settleUntil;
    }
    const ceiling = fresh || until<=t ? 1.4 : 1.4-.84*unit((until-t)/.14);
    return Math.min(ceiling,1.4-(this.depth ?? .69)*excess);
  }
  prepareGrain(i) {
    const {ctx,channels,tyreTrim,quality,noiseBuf} = this.a;
    if (!noiseBuf || !channels?.road || !tyreTrim || quality >= 2 || ctx.state === "closed") return;
    if (i < 4) this.wheels[i].tyre ??= new Grain(ctx,tyreTrim,noiseBuf,.47 + i*1.13);
    else this.sky.layers[i-4] ??= new Grain(ctx,channels.road,noiseBuf,.25 + (i-4)*.72);
  }
  // Decode completion can make four loops playable on the same tick.
  // Wire the optional gain, filters and pan before the decoder runs.
  // Sources have no buffer and stay unstarted until a real contact.
  prepareRoad(url) {
    const {ctx,channels,quality} = this.a, road = channels?.road;
    if (!road || quality >= 2 || ctx.state === "closed" || ctx.startRendering) return;
    const highpass = url.endsWith("/edge.mp3") ? 49 :
      /\/(wet|mud|grass|paving|gravel)\.mp3$/.test(url) ? 45 : 0;
    if (!highpass) return;
    const pools = road._roadVoices ??= {};
    const spare = pools[highpass] ??= [];
    while (spare.length < 4) spare.push(new FieldVoice(ctx,road,null,{highpass}));
  }
  // The first four edge takes can all fire on entry. Replenish the
  // unstarted slots before later stones, without delaying real contacts.
  // Later hits are still synchronous if the browser has no idle time.
  refillRoad() {
    const a = this.a, ctx = a.ctx, road = a.channels.road;
    const spare = road._roadVoices?.[49];
    if (!this.pendingTaps && !(spare?.length < 4) && (this.wheels[2].carried <= STONE_FLOOR || this.wheels[2].knock) &&
        (this.wheels[3].carried <= STONE_FLOOR || this.wheels[3].knock)) return;
    if (this.filling || ctx.startRendering || !globalThis.scheduler?.postTask ||
        globalThis.navigator?.connection?.saveData) return;
    this.filling = true;
    scheduler.postTask(()=>{
      this.filling = false;
      if (a.ctx !== ctx || a.channels?.road !== road || !a.audible || a.quality >= 2 || ctx.state === "closed") return;
      if (spare?.length < 4) spare.push(new FieldVoice(ctx,road,null,{highpass:49}));
      // Fill one wheel per task. The first contact has already played.
      if (this.pendingTaps) {
        this.pendingTaps = false;
        let prepared = false;
        for (let c=0; c<4; ++c) {
          const w = this.wheels[c], g = w.road;
          if (!g?.live || w.carried <= STONE_FLOOR || (g.taps?.[1] && (c < 2 || g.taps[2]))) continue;
          if (prepared) { this.pendingTaps = true; break; }
          const dest = a.roadStereo[c%2];
          tapPath(g,0,dest,ctx,2.3);
          tapPath(g,1,dest,ctx,2);
          if (c >= 2) tapPath(g,2,dest,ctx,3);
          prepared = true;
        }
      }
      for (let c=2;c<4;c++) {
        const w = this.wheels[c];
        if (w.carried > STONE_FLOOR && !w.knock && ctx.createOscillator) {
          const source = ctx.createOscillator(), envelope = ctx.createGain();
          envelope.gain.value = 0;
          const dest = a.roadStereo[c%2];
          source.connect(envelope).connect(dest);
          w.knock = {source,envelope,dest};
        }
      }
    },{priority:"background"}).catch(()=>{this.filling=false;});
  }
  clear() {
    this.motorOnly = false;
    const t = this.a.ctx.currentTime;
    for (const w of this.wheels) {
      w.road?.quiet(t);
      w.tyre?.quiet(t);
      if (w.knock) {
        w.knock.source.disconnect();
        w.knock.envelope.disconnect();
        w.knock = null;
      }
      w.clump = w.ripple = w.phase = w.braking = 0;
      w.input.recovery = w.cueUntil = w.settleUntil = 0;
      w.cue = w.driven = false;
      w.input.unwind = 0;
      w.carried = w.next = w.joint = 0;
      w.last = null;
      w.held = false;
    }
    this.tick = null;
    this.pendingTaps = false;
    this.stoneAt = 0;
    this.sky.reset(t);
    this.controls.clear();
    this.motion.clear(t);
    this.field.clear(t);
    this.depth = .69;
  }
  map(c, i, wheel, extras, sim, contact, kerbGain) {
    const a = this.a, g = a.surfaces;
    const tyre = extras?.tyres?.[i];
    const value = extras?.materials?.[i] ?? tyre?.material ?? wheel.surfaceMaterial ?? mapped(sim, i);
    const id = this.wheels[c].explicit = value == null ? null : materialName(value,tyre?.kerb);
    if (!id || !contact) return;
    const edge = id === "rumbleKerb";
    g.kerb[c] = edge ? 1 : 0;
    a._kerbHit[c] = edge ? kerbGain : 0;
    g.grit[c] = id === "gravel" ? 1 : 0;
    g.paving[c] = id === "pavedRunoff" || id === "abrasiveRunoff" ? 1 : 0;
    g.off[c] = g.grit[c] ? .76 : id === "grass" ? 1 : 0;
  }
  /** A loaded wheel has come onto a single thing of a living road (road-things.js, RoadWatch): its own short sound.
   *  `strength` 0..1 by its height and the car's speed, `left` the side of the car. */
  thing(kind, strength, left) {
    const a = this.a, k = unit(strength), side = a.roadStereo?.[left ? 0 : 1];
    if (!k || !side || !a.noiseBuf) return;
    if (kind === "cover") { a.knock(410, .16*k, .06, side); a.burst(1900, .22*k, .05, 2.4, 0, side); } // iron in a frame
    else if (kind === "joint" || kind === "slab-joint") { a.burst(300, .26*k, .045, 1.3, 0, side); a.knock(132, .08*k, .04, side); } // the tick of tar
    else if (kind === "patch") a.burst(210, .17*k, .06, 1.1, 0, side); // the edge of another asphalt
    else a.knock(kind === "trench" ? 84 : 96, .17*k, .11, side); // trench, hump, bump: the body's own thud
  }
  wheel(c, x, t, dt, rate, mix) {
    const w = this.wheels[c], a = this.a, b = surface(x, w.bed);
    if (!w.road && b.level) w.road = new Grain(a.ctx, a.channels.road, a.noiseBuf, c * 1.017);
    // Corrugations too fast for frame ticks still beat at the rolling
    // frequency. Slower concrete seams get individual suspension hits.
    if (b.hz >= 34 && b.material !== "rumbleKerb") {
      b.body = b.hz * rate;
      b.high *= .66;
    }
    const m = b.material;
    if (b.level && (m === "sand" || m === "dirt" || m === "oldAsphalt")) {
      w.clump = (w.clump || 0) + dt * rate * travel(x.speed);
      const swell = .33*Math.sin(w.clump*1.87+c) + .21*Math.sin(w.clump*2.7+2*c);
      b.level *= 1+swell;
      b.grit *= 1+swell*.38;
    }
    // Leave the smooth noise bed running between control changes.
    // Block spacing and loose stones still advance on every frame.
    if (w.road && !(b.level && m === w.last && !b.hz && w.body === b.body &&
        w.high === b.high && w.grit === b.grit && w.gain === b.level*mix && w.pan === b.pan)) {
      w.body = b.body;
      w.high = b.high;
      w.grit = b.grit;
      w.gain = b.level*mix;
      w.pan = b.pan;
      target(w.road.bands[0].q, b.hz >= 34 ? 6 : 1.4, t);
      w.road.play(b, t, mix * (b.hz >= 34 ? 1.65 : 1));
      // Clock close-set blocks at audio rate, including at high speed.
      const blocks = m === "cobbles" || m === "grassGrid";
      if (blocks || w.road.ridge)
        w.road.ridges(a.ctx, blocks && b.level ? b.hz * rate : 0, b.level * mix * (m === "grassGrid" ? .69 : b.stepMm / 6), t);
    }
    if (b.level && m === "metal" && w.last !== m) {
      if (c<2 && this.field.buffers.ground) this.field.hit("rattle",t,.173*mix,rate*(1+c*.058),x.side,a.channels.road);
      // One leading lip per contact. A plate is smooth between the edges.
      const side = a.roadStereo[c%2], impact = b.level * mix * b.stepMm / 4;
      a.knock(158, impact * 1.72, .063, side);
      a.burst(2330, impact * 2.4, .099, 7, 0, side);
      if (a.ctx.createOscillator) {
        for (const hz of [684, 1623]) {
          const panel = a.ctx.createOscillator(), g = a.ctx.createGain();
          panel.frequency.value = hz + 6*c;
          g.gain.setValueAtTime(.0001,t);
          g.gain.linearRampToValueAtTime(impact * (hz<900 ? .243 : .146), t+.002);
          g.gain.exponentialRampToValueAtTime(.0001,t+.074);
          panel.connect(g).connect(side);
          panel.start(t);
          panel.stop(t+.15);
        }
      }
    }
    if (m !== w.last) {
      w.joint = 0;
      // The recorded stone shower has a distance counter for each
      // microphone. Decorrelate the second stones, never the entry hit.
      if (m === "gravel" && b.level) {
        const mic = a.surfaces?.wheels?.[c];
        if (mic?.last === m && mic.loaded && mic.travel >= 0 && mic.travel < 4)
          mic.travel -= c * 5.3;
      }
    }
    const rubble = m === "gravel" || m === "dirt" || m === "abrasiveRunoff";
    if (b.level && rubble) {
      // The first loaded tyre strikes immediately. Offset simultaneous
      // pickups so four tyres never sound like a single amplified stone.
      if (w.carried <= STONE_FLOOR && b.loose > STONE_FLOOR) {
        this.pendingTaps = true;
        w.next = Math.max(t, this.stoneAt || 0);
        this.stoneAt = w.next + .017 / rate;
      }
      w.carried = Math.max(w.carried, b.loose);
    } else if (w.carried) {
      // Below the last audible pickup the steady road can settle again.
      // An exponential alone would keep every wheel on the full path.
      w.carried *= Math.exp(-dt * (.76 + travel(x.speed) * .018));
      if (w.carried <= STONE_FLOOR) w.carried = 0;
    }
    if (b.level && w.last && w.last !== m && (m === "sausageKerb" || m === "rampedKerb")) {
      const tall = m === "sausageKerb";
      const side = a.roadStereo[c%2];
      a.knock(tall ? 153 : 188, b.level * mix * (tall ? 1.95 : 1.32), tall ? .165 : .11, side);
      a.burst(tall ? 345 : 510, b.level * mix * 2, .095, .9, (tall ? .094 : .046)/rate, side);
      a.burst(tall ? 102 : 169, b.level * mix * (tall ? 2.4 : 1.4), tall ? .115 : .063, 1.6, 0, a.roadStereo[c%2]);
    }
    // Kerb teeth in the base graph already follow actual travel direction.
    if (b.level && b.hz && b.hz < 34 && m !== "cobbles" && m !== "grassGrid" && m !== "rumbleKerb" && t >= w.joint) {
      a.burst(260, b.level * mix * 2.5, .054, 1.3, 0, a.roadStereo[c%2]);
      if (c<2) a.knock(124, b.level * mix * .63, .047, a.roadStereo[c%2]);
      w.joint = t + 1 / (b.hz * rate);
    }
    if (w.carried <= STONE_FLOOR && w.road?.taps) w.road.clearTaps();
    if (b.level && w.carried > STONE_FLOOR && t >= w.next) {
      w.seed = Math.imul(w.seed, 1664525) + 1013904223 >>> 0;
      const u = w.seed / 4294967296;
      const gain = (rubble ? .59 : .74) * mix * w.carried * (.4 + u) * unit(x.speed / 12);
      const dest = a.roadStereo[c%2];
      // Larger stones bounce off the floor once more after the wheel
      // reaches tarmac. Offset the two sides and leave gaps in the shower.
      if (u > .55 && c>=2) {
        if (w.knock?.dest === dest) {
          a.knock(187+89*u, gain*.63, .048, dest, w.knock);
          w.knock = null;
        } else a.knock(187+89*u, gain*.63, .048, dest);
        tap(a, w.road, 2, dest, t, 710+420*u, gain*1.25, .021, 3, (.036+.041*u)/rate);
      }
      tap(a, w.road, 0, dest, t, 1620 + 3050*u, gain, .012 + .009*u, 2.3);
      tap(a, w.road, 1, dest, t, 408 + 414*u, gain*.8, .037, 2, .004);
      w.next = t + (.036 + .115*u) / ((.4 + w.carried) * rate);
    }
    w.last = b.level ? m : null;
  }
  drive(state, order, sim, extras, speed, wet, dt, rate, cockpit, tv, motorOnly = false, deposits = null) {
    const a = this.a, g = a.surfaces, t = a.ctx.currentTime;
    if (!a.noiseBuf || !a.ctx.createStereoPanner) return;
    // Under sustained dropouts remove optional loops first. Preserve
    // independent wheel contact, tyre warnings, switches and flash timing.
    const light = a.quality >= 2;
    if (light !== this.light) {
      if (light) {
        this.motion.clear(t);
        this.field.silence(t);
        for (const w of this.wheels) {
          w.tyre?.release(t);
          w.tyre = null;
          w.held = false;
        }
      }
      this.light = light;
    }
    if (this.tick != null && (state.tick < this.tick || state.tick - this.tick > 100 ||
        motorOnly && !this.motorOnly)) this.clear();
    this.motorOnly = motorOnly;
    this.tick = state.tick;
    if (!light) {
      if (!motorOnly && !this.motion.loading) this.motion.warm();
      if (!this.field.wait.contact) this.field.warm("contact");
    }
    this.depth = light ? .69 : this.field.buffers.contact ? 1.255 : this.motion.buffer ? .84 : .69;
    const motor = unit((a.revTarget / rate - 1200)/10800), load = unit(a.loadTarget);
    const throttleOff = (1-load)**2, rolling = unit((speed-4)/16);
    const balance = (a._radioDuckActive ? .35 : 1) * (tv ? .6 : 1);
    this.field.motor(t,load,rate,cockpit,tv,balance,dt);
    if (motorOnly) { this.field.finish(t); return; }
    if (!light) {
      this.field.crowd(t,this.sky,cockpit,tv);
    }
    const rpmRate = (.61 + .75*motor) * rate;
    // With the recorded motor awake, let the broad coasting loop
    // enter behind the pitched overrun instead of arriving all at once.
    const coast = cockpit && this.field.buffers.contact ? .39*(1-.78*this.field.charge) : cockpit ? 1.25 : .82;
    this.motion.layer("coast",0,t,rolling * motor * throttleOff * balance * coast,
      rpmRate,0,a.channels.exhaust);
    const shock = this.field.unload(t);
    this.motion.layer("gear",1,t,rolling * (.13 + .13*throttleOff + .095*load) * balance *
      (cockpit ? 1.8-.66*throttleOff : .42)*(1-.92*shock), (.65+speed/116)*rate,cockpit ? -.13 : 0,a.channels.gears);
    if (cockpit) {
      this.controls.inside = true;
      if (!this.controls.loading) this.controls.warm();
      this.controls.update(state, extras);
    } else if (this.controls.inside) this.controls.clear();
    const sky = extras?.weather;
    const input = sky?.rain != null && sky.waterDepth != null && !extras.draftLevel && !extras.draftPan
      ? sky : {rain:wet, waterDepth:wet, draftLevel:extras?.draftLevel, draftPan:extras?.draftPan, ...sky};
    this.sky.frame(input, speed, dt, rate, cockpit, tv, (a._radioDuckActive ? .53 : 1) * (cockpit ? .81 : 1));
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
      const condition = extras?.tyres?.[i];
      x.looseness = extras?.looseness?.[i] ?? condition?.looseness;
      x.stepMm = condition?.stepMm;
      x.wetness = condition?.waterDepth ?? wet;
      x.side = (c%2 ? 1 : -1) * (tv ? .13 : .77);
      const w = this.wheels[c];
      x.temperature = condition?.temperature ?? a._cornerTemps[c];
      x.wear = condition?.wear ?? sim?.tireWear?.(i);
      x.graining = condition?.graining ?? sim?.tireGraining?.(i);
      x.blistering = condition?.blistering ?? sim?.tireBlistering?.(i);
      x.lock = a._cornerLocks[c];
      x.preLock = a._cornerPreLocks[c];
      x.bite = a._cornerBite[c];
      x.rear = c >= 2;
      const silent = x.slip <= .34 && !x.bite && !x.preLock && !x.lock && !x.spin &&
        !x.wear && !x.graining && !x.blistering;
      // A layer of mud between the tyre and the asphalt takes the
      // edge off the hiss. Keep lock and brake warnings intact.
      const braking = Math.max(unit(x.preLock), unit(x.lock));
      const dirt = deposits ? unit(deposits.dirt?.[i]) * (1 - Math.max(braking, unit(x.bite))) : 0;
      const ground = (1 - .8 * g.off[c]) * (1 - .72 * dirt);
      const scuff = rolling * unit(x.load/1350) * balance * ground * (1-.49*x.wetness);
      // As a braked wheel picks up speed again, keep only the scrub left
      // by the previous deformation. Never extend lock or pre-lock cues.
      if (!scuff || light || !this.field.buffers.contact) w.braking = 0;
      else if (w.braking > braking) {
        w.braking = Math.max(braking, w.braking * Math.exp(-dt*rate/.16));
        if (w.braking < .018) w.braking = 0;
      } else w.braking = braking;
      x.recovery = Math.max(0,w.braking-braking);
      // Keep adhesion pulses moving even when the wheel itself stops.
      // Both the recording and the tread filter share the same pressure.
      if (!light && (x.slip>1 || x.lock || x.spin || x.blistering)) {
        w.ripple += dt * rate * (19 + .51*speed + 2*c + 11*unit(x.spin) - 6*unit(x.lock));
        x.pulse = Math.sin(w.ripple) + .45*Math.sin(w.ripple*1.71);
      } else x.pulse = 0;
      let angular;
      if (!light) {
        // Integrate speed. Multiplying uptime by the current speed creates
        // a pitch jump at every change in acceleration or replay rate.
        const rotors = extras?.rotors;
        const omega = rotors?.tick === state.tick ? rotors?.omega?.[i] : NaN;
        angular = Number.isFinite(omega) ? Math.abs(omega) : speed / .33 * ((a._cornerRolls?.[c] ?? 1) + .56*unit(x.spin));
        x.phase = w.phase = ((w.phase || 0) + dt * rate * angular) % (2*Math.PI);
        // The settled scrub keeps its playhead and gain. Every onset,
        // lift, material change or buffer arrival takes the full path.
        const settled = x.material === "freshAsphalt" && !w.carried && !x.looseness &&
          !x.recovery && !x.unwind && !x.lock && !x.spin && !x.wear && !x.graining && !x.blistering && x.slip <= .85 &&
          x.temperature >= 72 && this.field.buffers.contact && this.field.buffers.ground;
        // The quiet road has 21–26 ms smoothing. Coalesce very small
        // speed increments for at most one 60 Hz frame. Preserve all
        // wheel-load, slip, brake and camera changes without delay.
        const steadySpeed = w.speed === speed || (speed > 16 && Math.abs(speed-w.speed) < .2 && t-w.at < .021);
        if (settled && w.held && w.dirt === dirt && steadySpeed && w.load === x.load && w.slip === x.slip &&
            w.temp === x.temperature && w.wet === x.wetness && w.rate === rate && w.mix === mix &&
            w.bite === x.bite && w.preLock === x.preLock && w.side === x.side) {
          // Rolling continues over new patches even at constant speed.
          // Only the front axle carries this layer without wheelspin.
          if (c < 2) this.field.rollingBed(c,x,t,rate,mix,unit(speed/75));
          if (w.scrubbing) w.scrubbing.at = t;
          continue;
        }
        this.field.contact(c,x,t,rate,mix,scuff);
        w.held = !!settled;
        if (settled) {
          const rub = this.field.loops.get(c+4);
          w.scrubbing = rub?.at === t ? rub : null;
          if (this.motion.voices.has(c) || this.motion.voices.has(c+4)) w.held = false;
          w.at = t;
          w.speed = speed;
          w.load = x.load;
          w.slip = x.slip;
          w.temp = x.temperature;
          w.dirt = dirt;
          w.wet = x.wetness;
          w.rate = rate;
          w.mix = mix;
          w.bite = x.bite;
          w.preLock = x.preLock;
          w.side = x.side;
        }
      } else this.field.lockEdge(c,x.lock,scuff);
      // Keep the old loops as fallback. Two recordings following the
      // same slip envelope otherwise repeat their pitch sweep together.
      const patch = silent ? null : tread(x, w.patch);
      const fallback = this.field.buffers.contact ? 0 : scuff;
      if (fallback && x.spin || this.motion.voices.has(c))
        this.motion.layer(c,2,t,fallback*x.spin*.88,(.78+.09*x.spin+speed*.004)*rate,x.side,a.tyreTrim);
      if (fallback && (x.lock || x.slip>1) || this.motion.voices.has(c+4))
        this.motion.layer(c+4,3,t,fallback*Math.max(x.lock,.57*unit(x.slip-1))*.46,
          (.63+.48*unit(speed/70)+.13*x.lock)*rate,x.side,a.tyreTrim);
      this.wheel(c, x, t, dt * rate, rate, patch ? mix * (1 - .32*unit(patch.level * 7)) : mix);
      if (light) continue;
      if (!patch) {
        if (w.tyre?.live) w.tyre.quiet(t);
        continue;
      }
      if (!w.tyre && patch.level) w.tyre = new Grain(a.ctx, a.tyreTrim, a.noiseBuf, .47 + c*1.13);
      if (w.tyre) {
        // Rubber sticks and releases at the footprint. Torn tread interrupts
        // that band in uneven groups as it rotates back onto the ground.
        const chip = unit(x.graining), hot = unit(x.blistering);
        // Use the audio clock for the high-speed rotating scabs. A frame
        // envelope alone can miss nearly a whole rotation on slower PCs.
        const damage = Math.max(hot,chip*.62,unit(x.wear)*.48);
        if (damage || w.tyre.ridge) {
          const hz = damage && scuff ? angular*rate/(2*Math.PI) : 0;
          w.tyre.ridges(a.ctx,hz,damage*scuff*(.153+.15*hot),t);
        }
        if (chip) patch.level *= 1 + chip*(.23+.46*Math.sin(2*w.phase));
        if (hot || x.spin) {
          const lift = .5 + .5*Math.cos(w.phase + .81*c);
          if (hot) patch.level *= 1 + hot*(2.3*lift**6 - .3);
          if (x.spin) patch.level *= 1 + x.spin*(.39*Math.sin(.74*w.phase)+.21*lift);
        }
        target(w.tyre.bands[1].q, .84 + chip*2.3 + patch.tear*5.8, t);
      }
      if (patch.tear) {
        // A locked contact chatters. Avoid a clean, fixed oscillator note.
        const shiver = x.pulse;
        patch.grit *= 1 + .13*shiver*patch.tear;
        patch.level *= 1 + .23*shiver*patch.tear;
      }
      const skid = Math.max(x.spin,x.lock,unit(x.slip-1));
      if (skid) {
        patch.body *= 1 + .17*Math.sin(w.ripple*.47);
        patch.grit *= 1 + .18*Math.sin(w.ripple*1.2);
        patch.level *= 1 + .94*skid;
      }
      patch.grit *= 1 - .44 * dirt;
      patch.body *= 1 - .19 * dirt;
      w.tyre?.play(patch, t, (1-.3*x.lock) * ground * (tv ? .24 : cockpit ? 1 : .75));
    }
    if (!light && (this.pendingTaps || a.channels.road?._roadVoices || this.wheels[2].carried > STONE_FLOOR || this.wheels[3].carried > STONE_FLOOR))
      this.refillRoad();
    this.field.finish(t);
  }
}

// tyreSlip is a magnitude relative to the peak. spin and lock are separate
// signed-slip decisions made by the car. A high vertical load alone is quiet.
export function tread(x, out = {}) {
  const temp = Number.isFinite(x.temperature) ? x.temperature : 85;
  const cold = unit((72-temp)/43), hot = unit((temp-104)/30);
  const worn = unit(x.wear), grain = unit(x.graining), blister = unit(x.blistering);
  const v = travel(x.speed), grip = unit((v-1.8)/6) * Math.sqrt(unit(x.load/2600));
  const shear = unit((x.slip-.34)/.92), spin = unit(x.spin), lock = unit(x.lock);
  const edge = Math.max(unit(x.bite), unit(x.preLock), shear*(1-shear)*2);
  const ripping = Math.max(shear, spin, lock);
  const front = !x.rear;
  out.pan = x.side;
  out.body = (front ? 705 : 348) * (1 + .36*grain - .42*blister + .24*shear);
  out.grit = (front ? 2420 : 1360) * (1 + .23*cold - .21*hot + .25*spin - .22*lock + .16*worn);
  out.high = unit(.48 + .28*cold - .18*hot + .32*grain + .13*worn - .14*blister);
  out.level = grip * (1-.48*unit(x.wetness)) *
    (.125*edge + .06*ripping + .105*blister + .095*grain + .063*worn + .11*lock + .064*spin + .043*cold*shear + .04*hot*shear);
  out.tear = grip * (1-unit(x.wetness)*.65) * Math.max(lock, .72*spin, .53*blister, .52*unit(x.slip-1));
  return out;
}

// Rain reaching the car and water retained on the road are independent.
// A flash is a changing event ID, never a random consequence of wet asphalt.
export function weather(state = {}, out = {}) {
  const rain = unit(state.rain), water = unit(state.waterDepth);
  out.rain = rain;
  out.water = water;
  out.stage = !rain ? "dry" : rain < .23 ? "drizzle" : rain < .58 ? "steady" : rain < .86 ? "heavy" : "cloudburst";
  const wind = state.wind, right = wind?.right, forward = wind?.forward;
  if (Number.isFinite(right) && Number.isFinite(forward)) {
    const speed = Math.hypot(right,forward);
    out.wind = unit(speed / 30);
    out.pan = speed ? right / speed : 0;
  } else {
    out.wind = unit(Math.abs(wind || 0) / 30);
    out.pan = Math.sin(Number.isFinite(state.direction) ? state.direction : 0);
  }
  const distance = state.lightningDistance ?? state.stormDistance;
  out.delay = Number.isFinite(distance) && distance >= 0 ? distance / 343 : null;
  return out;
}

class Sky {
  constructor(a,field) {
    this.field = field;
    this.a = a;
    this.state = {};
    this.layers = [];
    this.pending = [];
  }
  reset(t) {
    for (const layer of this.layers) layer?.quiet(t);
    this.pending.length = 0;
    this.active = this.rain = this.dropAt = this.floorAt = 0;
    this.time = this.count = 0;
    this.flash = null;
  }
  layer(i, body, grit, level, pan, t) {
    const a = this.a;
    if (a.quality >= 2 && i !== 0 && i !== 3) {
      this.layers[i]?.release(t);
      this.layers[i] = null;
      return;
    }
    if (!level) return this.layers[i]?.quiet(t);
    const layer = this.layers[i] ??= new Grain(a.ctx, a.channels.road, a.noiseBuf, .25 + i * .72);
    layer.bed(t, pan, body, grit, level, .57);
  }
  frame(input, v, dt, rate, cabin, tv, mix) {
    const s = weather(input, this.state), a = this.a, t = a.ctx.currentTime;
    // Air across the visor follows road speed through torque cuts, even
    // in still weather. Keep both ears on the same playback clock.
    if (cabin && v > 7 && !(a.quality >= 2)) {
      if (!this.field.wait.ground) this.field.warm("ground");
      // Preserve speed cues beyond 200 km/h. The same pressure wave
      // reaches both ears, but the wake buffets one side first.
      const rush = unit((v-7)/84), tow = unit(input.draftLevel);
      const cross = .31*s.wind*s.pan + .38*tow*Math.max(-1,Math.min(1,input.draftPan || 0));
      const level = mix*rush*(1.39-.65*rush)*(1-.43*tow)*(1-.28*s.rain);
      const pitch = rate*(.72+.67*rush);
      this.field.loop("windL","windL",t,level*(1-cross),pitch,-.83,a.channels.road,.085);
      this.field.loop("windR","windR",t,level*(1+cross),pitch,.83,a.channels.road,.085);
    }
    if (!s.rain && !s.water && !s.wind && !this.rain && !this.pending.length &&
        input.lightningId == null && input.flash == null && !this.active) return;
    this.active = s.rain || s.water || s.wind;
    this.time += dt * rate;
    const pace = unit(v/65), wash = (input.spray ?? input.draftLevel) || 0;
    this.rain = s.rain >= (this.rain || 0) ? s.rain : s.rain + (this.rain - s.rain) * Math.exp(-dt*rate/.53);
    if (this.rain < .001) this.rain = 0;
    const rain = this.rain, spray = s.water * pace * unit(wash);
    if (!(a.quality >= 2)) this.field.rain(t,s,pace,rate,mix);
    const roof = unit(input.stands ?? this.stands), wind = s.wind;
    const gust = 1 + .19*Math.sin(this.time*1.73) + .12*Math.cos(this.time*4.2);
    this.layer(0, 510 + 630*rain, 4780, mix * (.024*Math.sqrt(rain) + .061*rain*rain)*gust, -.34, t);
    this.layer(1, 310 + 340*rain, 3170, mix * (.018*Math.sqrt(rain) + .12*rain**3), .44, t);
    this.layer(2, 205, 2310, mix * roof * rain * (cabin ? .045 : .146), this.standPan ?? 0, t);
    // At rest the driver can hear the crosswind around the cockpit.
    // This is weather, not road-speed noise. It vanishes in still air.
    const exposed = cabin ? unit(1-v/15)*(1-rain) : 0;
    this.layer(3, 126 + 310*wind, 1260, mix * (.135+.17*exposed)*gust*wind, s.pan*.81, t);
    this.layer(4, 665, 5550, mix * spray * .10, input.draftPan || 0, t);
    if (rain && cabin && t >= this.dropAt) {
      const h = .5 + .5*Math.sin(++this.count*141.871 + 3*Math.cos(this.count*3.27));
      // Hollow halo impacts above the sharper independent helmet drops.
      const side = h>.47 ? 1 : 0, echo = h>.38 ? 0 : 1;
      tap(a, this.layers[0], side, a.roadStereo[side], t, 910 + 640*h, mix * (.275 + .12*rain), .06, 2.4);
      if (h < .82) tap(a, this.layers[0], 2+echo, a.roadStereo[echo], t, 2700 + 1400*h, mix*.16, .03, 1.9, .026/rate);
      this.dropAt = t + (.033 + .12*h*h) / ((.11 + rain*1.85) * rate);
    }
    if ((spray || s.water*pace) && !tv && t >= this.floorAt) {
      tap(a, rain ? this.layers[0] : this.layers[4], 4, a.channels.road, t,
        345 + pace*100, mix * (.054*s.water*pace + .11*spray), .11, 1.33);
      this.floorAt = t + (.11 + .033*Math.sin(t*23)) / rate;
    }
    const flash = input.lightningId ?? input.flash;
    if (flash != null && this.flash !== flash && s.delay != null) {
      this.flash = flash;
      if (this.pending.length < 6) this.pending.push({at:this.time + s.delay, gain: 1.24/(1+s.delay*.38)});
    }
    for (let i=this.pending.length-1;i>=0;i--) {
      const event = this.pending[i];
      if (this.time < event.at) continue;
      this.pending.splice(i,1);
      if (this.field.hit("roll",t,mix*event.gain*1.6,rate,s.pan*.36,a.channels.road)) continue;
      for (const [freq,delay,strength] of [[182,0,1],[83,.14,1.2],[117,.49,.75],[70,.83,.6]]) {
        a.burst(freq, mix * event.gain * strength, 1.85, .8, delay / rate, a.channels.road);
      }
    }
  }
}

// A single optional bank for sustained mechanical sounds. Two seconds
// per loop, 50 ms of wraparound on each edge for the codec. Sources
// only run while a load, a lock or rotating rear rubber needs them.
class Motion {
  constructor(a) {
    this.a = a;
    this.voices = new Map();
  }
  warm() {
    const ctx = this.a.ctx;
    if (this.loading || !ctx.decodeAudioData || globalThis.navigator?.connection?.saveData) return this.loading;
    this.loading = fetch("/sound-controls/motion.mp3").then(async response=>{
      if (!response.ok) return;
      const buffer = await ctx.decodeAudioData(await response.arrayBuffer());
      if (ctx.state !== "closed" && buffer.duration >= 8.36) this.buffer = buffer;
    }).catch(()=>{});
    return this.loading;
  }
  clear(t) {
    for (const [key,v] of this.voices) this.stop(key,v,t);
  }
  stop(key,v,t) {
    target(v.gain,0,t,.014);
    v.src.stop(t+.09);
    this.voices.delete(key);
  }
  layer(key,index,t,amount,speed,pan,dest) {
    if (!this.buffer || this.a.quality >= 2) return;
    let v = this.voices.get(key);
    if (!(amount > .003)) {
      if (v) {
        target(v.gain,0,t,.018);
        if (t-v.last>.17) this.stop(key,v,t);
      }
      return;
    }
    if (!v) {
      const ctx=this.a.ctx, src=ctx.createBufferSource(), level=ctx.createGain();
      const panner=ctx.createStereoPanner(), tone=ctx.createBiquadFilter();
      tone.type="lowpass";
      tone.frequency.value=[2680,1440,3950,2600][index];
      src.buffer=this.buffer;
      src.loop=true;
      src.loopStart=.05+2.1*index;
      src.loopEnd=src.loopStart+2;
      level.gain.value=0;
      src.playbackRate.value=speed;
      panner.pan.value=pan;
      src.connect(tone).connect(level).connect(panner).connect(dest);
      src.onended=()=>{ src.disconnect(); tone.disconnect(); level.disconnect(); panner.disconnect(); };
      src.start(t,src.loopStart+(t*.41+(Number(key)||0)*.37)%2);
      this.voices.set(key,v={src,gain:level.gain,pan:panner.pan});
    }
    target(v.gain,amount,t,index < 2 ? .042 : .019);
    target(v.src.playbackRate,speed,t,.032);
    target(v.pan,pan,t);
    v.last=t;
  }
}

// One mono sprite, in 48 kHz frames. The oil pump is a filtered proxy for
// the drinks motor. No result from a late fetch can replay a missed action.
const cuts = {button:[1536,3264],thumb:[6336,2064],rotary:[9936,4080],paddle:[15552,4320],
  glove:[21408,12480],belt:[35424,9936],release:[46896,4928],visor:[53360,4965],
  raise:[59861,5077],radio:[66474,4608],drink:[72618,24480]};
export const controls = Object.keys(cuts);
export class Cockpit {
  constructor(audio,field) {
    this.field = field;
    this.a = audio;
    this.last = new Map();
    this.active = new Set();
    this.clear();
  }
  warm() {
    if (this.loading || !this.a.ctx.decodeAudioData) return this.loading;
    const ctx = this.a.ctx;
    this.loading = fetch("/sound-controls/wheel.mp3").then(async r => {
      if (!r.ok) return;
      const b = await ctx.decodeAudioData(await r.arrayBuffer());
      if (ctx.state !== "closed" && b.duration > 2) this.buffer = b;
    }).catch(() => {});
    return this.loading;
  }
  clear() {
    this.inside = false;
    this.last.clear();
    this.angle = this.drs = this.event = null;
    for (const v of this.active) {
      const t = this.a.ctx.currentTime;
      v.level.gain.setTargetAtTime(0,t,.004);
      v.src.stop(t+.022);
    }
    this.active.clear();
  }
  update(state, extras) {
    const angle = extras?.rimAngle, drs = extras?.drs;
    if (Number.isFinite(angle)) {
      if (this.angle == null) this.angle = angle;
      if (Math.abs(angle-this.angle) > .82) {
        this.play("glove", Math.sign(angle-this.angle));
        this.angle = angle;
      }
    }
    if (drs != null) {
      if (this.drs === false && drs > .5 && !state.replay) this.play("button", 1);
      this.drs = drs > .5;
    }
    const ev = extras?.control;
    if (ev?.id != null && this.event !== ev.id) {
      this.event = ev.id;
      this.play(ev.kind, ev.side);
    }
  }
  play(kind, side = 0) {
    const a = this.a, ctx = a.ctx, t = ctx.currentTime;
    // Background tabs may delay onended until after the next interaction.
    for (const v of this.active) if (v.end <= t) this.active.delete(v);
    if (!Object.hasOwn(cuts,kind) || !["cockpit","helmet"].includes(a._lastCam) ||
      !a.audible || a.still || a.muted || this.active.size >= 5) return false;
    const gap = kind === "glove" ? .62 : kind === "drink" ? .8 : .036;
    if (t - (this.last.get(kind) ?? -Infinity) < gap) return false;
    this.last.set(kind,t);
    const trim = (a._radioDuckActive ? .38 : 1) *
      (kind === "glove" ? .041 : kind === "belt" ? .148 : kind === "drink" ? .095 : kind === "radio" || kind === "visor" ? .14 : kind === "button" ? .37 : kind === "thumb" ? .32 : .22);
    const dest = a.channels.gears;
    if ((kind === "visor" || kind === "rotary") &&
      this.field?.hit(kind,t,trim*(kind==="visor" ? 2.5 : 1.65),1,.44*side,dest)) return true;
    if (!this.buffer) {
      const f = [2130,3370,1330,840,530,735,1170,580,810,2790,380][controls.indexOf(kind)];
      a.burst(f,trim,kind === "drink" ? .37 : kind === "glove" ? .11 : .027,1.9,0,dest);
      this.warm();
      return true;
    }
    const src = ctx.createBufferSource(), pan = ctx.createStereoPanner(), level = ctx.createGain();
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = kind === "drink" ? 710 : kind === "glove" ? 1720 : 8200;
    if (kind === "radio" || kind === "visor") {
      filter.type = "highpass";
      filter.frequency.value = kind === "radio" ? 1680 : 680;
      a.burst(kind === "radio" ? 3300 : 1150,.069,.079,1.1,.013,dest);
    }
    src.buffer = this.buffer;
    const [start, frames] = cuts[kind];
    const rate = (kind === "thumb" ? 1.31 : kind === "drink" ? .86 : 1) * (1+.026*Math.sin(179*t));
    src.playbackRate.value = rate;
    pan.pan.value = .49 * Math.max(-1,Math.min(1,side || 0));
    level.gain.value = trim;
    const v = {src,level,end:t+frames/(48000*rate)};
    src.connect(filter).connect(level).connect(pan).connect(dest);
    this.active.add(v);
    src.onended = () => {
      this.active.delete(v);
      src.disconnect(); filter.disconnect(); level.disconnect(); pan.disconnect();
    };
    src.start(t,start/48000,frames/48000);
    return true;
  }
}
