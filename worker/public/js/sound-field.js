// Optional field recordings. The simulation owns pitch, event timing and stereo position.
// A missing file never holds up the car and never plays a stale hit after decoding.
import {cuts} from "./sound-cuts.js";

const unit = x => x > 0 ? Math.min(1,x) : 0;
function grain(index,corner) {
  const key = Math.imul(index+17+4621*corner, 0x45d9f3b);
  return Math.imul(key ^ key>>>16, 0x45d9f3b)/2147483648;
}
const files = {
  contact:"/sound-controls/contact.mp3", ground:"/sound-controls/ground.mp3",
  stands:"/sound-controls/stands.mp3", storm:"/sound-controls/storm.mp3"
};
function set(p,value,t,time) {
  if (p._field === value || (value !== 0 && Math.abs(p._field-value) < Math.abs(value)*.003)) return;
  p.setTargetAtTime(value,t,time);
  p._field = value;
}

// Materials map to different physical contributors. Keep joint spacing in
// the contact model: the strip recording supplies chassis chatter only.
const paths = {
  freshAsphalt:["road",.1901,.96], metal:["road",.11,1.43],
  oldAsphalt:["road",.15,1.08], coarseAsphalt:["road",.25,1.34],
  concrete:["road",.19,.82], polishedAsphalt:["road",.044,.71],
  pavedRunoff:["road",.17,1.24], abrasiveRunoff:["chips",.12,1.23],
  grass:["stalks",.29,1.12], grassGrid:["stalks",.15,1.36],
  artificialTurf:["stalks",.115,1.62], gravel:["stones",.48,.90],
  sand:["chips",.26,.54], dirt:["stones",.29,.59],
  rumbleKerb:["strip",.32,1.08], cobbles:["strip",.37,.76],
};

export class Field {
  constructor(audio) {
    this.a = audio;
    this.buffers = {};
    this.wait = {};
    this.loops = new Map();
    this.hits = new Set();
    this.cheerAt = this.crushAt = this.shock = this.charge = this.locked = this.wallSide = 0;
    this.held = this.cutFlow = this.distance = 0;
    this.roadAt = null;
    this.resetBlip();
  }
  warm(name) {
    const a = this.a, ctx = a.ctx;
    if (this.wait[name]) return this.wait[name];
    if (a.quality >= 2 || !ctx.decodeAudioData || globalThis.navigator?.connection?.saveData) return;
    return this.wait[name] = fetch(files[name]).then(async res=>{
      if (!res.ok) return;
      const b = await ctx.decodeAudioData(await res.arrayBuffer());
      if (ctx !== a.ctx || ctx.state === "closed" || !Number.isFinite(b.duration)) return;
      for (const [bank,start,n] of Object.values(cuts))
        if (bank === name && b.duration < (start+n)/48000) return;
      this.buffers[name] = b;
    }).catch(()=>{});
  }
  stop(v,t) {
    // A seek can precede the start of a delayed spray or rattle.
    // Remove its queued attack before fading out the active source.
    v.level.cancelScheduledValues?.(t);
    set(v.level,0,t,.012);
    v.src.stop(t+.066);
  }
  silence(t) {
    for (const v of this.loops.values()) this.stop(v,t);
    for (const v of this.hits) this.stop(v,t);
    this.loops.clear();
    this.hits.clear();
  }
  clear(t) {
    this.silence(t);
    this.shock = this.charge = this.locked = this.wash = 0;
    this.restoreCrash(t);
    this.cheerAt = this.crushAt = this.burst = this.liftAt = 0;
    this.prevGear = this.prevLoad = this.lastRPM = this.rejoin = this.beforeCut = null;
    this.held = this.cutFlow = this.distance = 0;
    this.roadAt = null;
    this.resetBlip();
  }
  start(name,t,rate,pan,dest,loop,offset) {
    const ctx = this.a.ctx, [bank,start,n] = cuts[name];
    const src = ctx.createBufferSource(), p = ctx.createStereoPanner(), g = ctx.createGain();
    src.buffer = this.buffers[bank];
    src.playbackRate.value = src.playbackRate._field = rate;
    p.pan.value = p.pan._field = pan;
    g.gain.value = 0;
    let body;
    if ((name === "rasp" || name === "mount") && ctx.createBiquadFilter) {
      body = ctx.createBiquadFilter();
      body.type = "lowpass";
      body.frequency.value = name === "mount" ? 690 : 1850;
      body.Q.value = .63;
      src.connect(body).connect(g);
    } else src.connect(g);
    g.connect(p).connect(dest);
    const v = {src,name,tone:body?.frequency,level:g.gain,pitch:src.playbackRate,pan:p.pan,end:t+n/48000/rate};
    src.onended = ()=>{
      src.disconnect(); body?.disconnect(); g.disconnect(); p.disconnect();
      this.hits.delete(v);
    };
    if (loop) {
      src.loop = true;
      src.loopStart = start/48000;
      src.loopEnd = (start+n)/48000;
      src.start(t,(start+n*offset)/48000);
    } else {
      this.hits.add(v);
      src.start(t,start/48000,n/48000);
    }
    return v;
  }
  hit(name,t,gain,rate,pan,dest) {
    if (!(gain > 0) || !this.buffers[cuts[name][0]] || this.a.quality >= 2) return false;
    for (const v of this.hits) if (v.end <= t) this.hits.delete(v);
    if (this.hits.size >= 9) return false;
    const v = this.start(name,t,rate,pan,dest,false,0);
    v.level.value = gain;
    if (name === "lock") v.level.setTargetAtTime(0,t+.018/rate,.041/rate);
    if (name === "vent") v.level.setTargetAtTime(0,t+.048/rate,.069/rate);
    if (name === "sheet") {
      v.level.value=0;
      v.level.setTargetAtTime(gain,t,.026);
      v.level.setTargetAtTime(0,t+.158,.105);
      // Free the bounded one-shot slot after the wash, even at low
      // playback rates where the source itself would last over 2 s.
      v.src.stop(v.end=t+.77);
    }
    return true;
  }
  loop(key,name,t,gain,rate,pan,dest,tau=.026) {
    if (!(gain > .003) || !this.buffers[cuts[name][0]]) return;
    let v = this.loops.get(key);
    if (v?.name !== name) {
      if (v) this.stop(v,t);
      const offset = (t*.313 + (Number(key)||0)*.217) % 1;
      v=this.start(name,t,rate,pan,dest,true,offset);
      v.key=key;
      this.loops.set(key,v);
    }
    v.at = t;
    set(v.level,gain,t,tau);
    if (v.pitch._field !== rate) set(v.pitch,rate,t,.019);
    if (v.pan._field !== pan) set(v.pan,pan,t,.06);
    return v;
  }
  finish(t) {
    for (const v of this.loops.values()) if (v.at !== t) {
      set(v.level,0,t,v.name==="scrub" || v.name==="drag" ? .044 : .019);
      if (t-v.at > .16) {
        this.stop(v,t);
        this.loops.delete(v.key);
      }
    }
  }
  // A short, compliant take-up after a hard strike. Change the sound
  // of the load on the shafts, never the RPM supplied by the car.
  unload(t) {
    if (!this.shock || t >= this.crushAt) return 0;
    const age = t + .54 - this.crushAt;
    const fall = unit((.54-age)/.43);
    return this.shock * unit(age/.027) * fall*(2-fall) * (.9 + .1*Math.cos(57*age));
  }
  resetBlip() {
    this.heat = this.blipPeak = this.blipTail = this.blipHeat = 0;
    this.tapOpen = false;
  }
  // A second application before the pipe cools has a softer initial
  // bark but leaves more vibration in the case. Latch prior load at
  // the start of the blip. Sampling a moving value throughout the
  // decay made consecutive releases converge almost immediately.
  stationary(load, rpm, dt) {
    if (load > .05) {
      if (!this.tapOpen) this.blipHeat = unit(this.heat*4);
      this.blipPeak = Math.max(this.blipPeak, unit(load*3)*unit((rpm-900)/900));
      this.blipTail = 0;
    } else if (this.blipPeak) {
      this.blipTail = this.blipPeak;
      this.blipPeak = 0;
    } else if (this.blipTail) {
      this.blipTail *= Math.exp(-dt/(.045+.21*this.blipHeat));
      if (this.blipTail < .001) this.blipTail = 0;
    }
    this.tapOpen = load > .05;
    this.heat += (unit(load*4)-this.heat)*unit(dt*(this.tapOpen ? 3 : .36));
  }
  motor(t,load,rate,cabin,tv,balance,dt = 1/60) {
    const a = this.a, rpm = a.revTarget, note = a.noteTarget ?? rpm, awake = unit((rpm/rate-1650)/2100);
    // The exhaust outlasts the intake on lift. Store the most recent
    // charge, then let it run down in playback time, including replays.
    const coast = Math.max(0, this.charge - load) * Math.exp(-dt*rate/.31);
    this.charge = load + coast;
    const pumping = awake * (1-load) * unit((rpm/rate-2500)/5200);
    const impact = a.prevGear === 0 && !(a._prevSpeed >= 1.2) ? 0 : this.unload(t);
    // The spark cuts, but a driven gearbox does not stop shaking
    // the case. Carry the previous frame's torque across engagement
    // only if it immediately followed a cut.
    const gear = a.prevGear;
    // Measure how far the shafts had to synchronize. The pressure
    // recovery on a short ratio step is quicker than on a large one.
    if (a._cutting) this.beforeCut ??= this.lastRPM;
    const drop = this.beforeCut > rpm ? unit(((this.beforeCut-rpm)/this.beforeCut-.11)/.15) : 1;
    const retained = rate <= 1.5 && gear === this.prevGear+1 ? this.cutFlow : 0;
    // The driver's chest still feels the turning assembly while the
    // combustion pressure falls. Keep its lower order continuous.
    const coupled = cabin && a._cutting && a._prevSpeed > 3 ? load : 0;
    if (!a._cutting) this.beforeCut = null;
    this.cutFlow = cabin && a._cutting ? unit((gear-1)/3)*load : 0;
    const pressure = awake * balance * (1-.86*impact) * (a._cutting ? .19+.44*this.cutFlow :
      .18+.82*load+.55*coast+.16*pumping) * (a._misfireMul ?? 1);
    // Reuse one decoded voice if the engine drops to its light mode.
    // No loads, extra filters for the body, one-shots or crowd in that mode.
    if (a.quality >= 2) {
      this.prevGear = a.prevGear;
      this.prevLoad = load;
      this.lastRPM = rpm;
      this.loop("power","power",t,.72*pressure,note/6000,0,a.channels.exhaust);
      return;
    }
    const level = unit((rpm/rate-3900)/7400);
    if (this.prevGear>0 && gear>this.prevGear && load>.35) {
      const tall = unit((gear-2)/4);
      if (!(a.events?.after.get("shiftup") > t)) this.hit("shift",t,(.39-.22*tall)*balance,rate*(.91+.31*tall),0,a.channels.gears);
      this.rejoin = t;
      // Only the remaining pressure loss is available to recover.
      // Otherwise both high gears reach the same clamp at full load.
      this.held = unit(retained*(1+1.24*(1-retained)*(1-drop)));
    }
    // Crossing the pedal threshold can take several frames. The retained
    // pressure distinguishes a brisk lift from rolling off gently.
    if (this.prevLoad>=.27 && load<.27 && this.charge>.52 && level>.26 && !(this.liftAt>t)) {
      // Residual pressure sets the brief release. The worklet is
      // already sounding the compressor, so keep its recording behind it.
      const pressureDrop = this.charge - load;
      this.hit("vent",t,(a.engine && a._voice ? .082 : .19)*balance*level*pressureDrop,
        rate*(.84+.33*pressureDrop),.17,a.channels.intake);
      this.liftAt=t+.61;
    }
    this.prevLoad=load;
    this.prevGear=gear;
    const slow = unit((1-rate)*2);
    // A fixed microphone hears more of the rear-facing pipe as the
    // car leaves. Use the pitch already computed for this camera.
    const away = tv && a._lastRpm>0 ? unit((1-rpm/rate/a._lastRpm)*7) : 0;
    // A shift interrupts exhaust flow before torque loads the new gear.
    // The airbox, exhaust and the mechanical catch settle at different rates.
    const since = this.rejoin == null ? 2 : Math.max(0,t-this.rejoin)*rate;
    const held = cabin ? this.held : 0;
    const shift = since < 1.2 ? Math.exp(-since/(.19-.14*held)) : 0;
    // Taller gears take up less shaft slack after the cut.
    const gap = unit(1-since/(.145-.063*unit((gear-1)/5)-.043*held));
    const flow = pressure * (1 - (.88-.42*held)*gap*gap);
    // At a closed pedal the residual note lives in the two orders.
    // A broad induction roar must not follow them down the entire hill.
    const loaded = unit(load + .48*coast);
    // A throttle tap at rest still drives the resonant exhaust. The
    // shorter loaded response takes over as the clutch picks up.
    const parked = cabin ? 1-unit(((a._prevSpeed ?? 0)-1)/6) : 0;
    // V6 firing at 3/rev, normalized to 300 Hz. A second, lower chassis
    // order is felt through the seat and survives slowed replays.
    const chest = level*(.55+.45*load)*(1-.51*impact), rise = Math.max(0,rpm-(this.lastRPM ?? rpm));
    this.lastRPM = rpm;
    const push = unit(rise / (9000 * Math.max(dt,.001)));
    // The rougher high orders lose pressure through a cut, but the
    // flowing column in the ports takes longer to settle on lift.
    const inletTail = cabin ? coast*(1-impact) : 0;
    // A spark cut removes the sharp edge before the lower vibration.
    // Do not fake a second pedal lift or change the sound of the shaft.
    const edge = coupled ? flow*(1-.84*coupled) : flow*(1-.88*shift*(1-.61*held));
    // The high edge is most exposed at sustained full load. Hold
    // back that band once the rate of climb settles.
    const hard = cabin ? loaded*unit(1-push)*unit(level*3) : 0;
    const grit = this.loop("rasp","rasp",t,edge*(.52+1.03*chest+.34*slow+.39*push+.14*shift+.36*pumping+.73*impact)*(tv ? 2.4 : cabin ? .67+.14*loaded+.16*level+.11*inletTail-.29*hard+.31*pumping : 1.46),
      note/6000,.05,a.channels.exhaust,inletTail > .07 ? .105 : .026);
    // Exhaust pressure falls on lift. The rotating assembly still
    // excites the upper wall modes as the motor brakes the car.
    if (grit?.tone) {
      const wall = cabin ? (1-parked)*(1090+1340*pumping+305*loaded)
        + parked*(990+1830*pumping) : 1250-185*pumping;
      set(grit.tone,wall+810*chest+550*push-530*impact+390*inletTail-260*hard,t,.055);
    }
    // The idle recording has a broad pair near 76 and 152 Hz.
    // Follow the two engine banks (1.5 and 3 orders) at physical
    // idle. Keep the structural rattle close to its natural pitch.
    const idle = cabin && awake<1 && !a._stall && !a.carDead
      ? (1-awake)*unit((rpm/rate-620)/260)*balance*(.031+.172*unit(a._prevSpeed/12))*
        (1-.46*gap)*(a._misfireMul ?? 1) : 0;
    // The idle sample falls away above its recorded range. A longer
    // stationary rev still leaves pressure when the engine falls back.
    if (cabin && a._prevSpeed<3 && !a._stall && !a.carDead) this.stationary(load,rpm/rate,dt*rate);
    else this.resetBlip();
    if (idle) {
      // Repeated blips leave a warmer pipe. Keep a slowly decaying
      // load history, separate from the fast pressure release.
      // The crank carries the attack. Soften the fixed recording
      // under it and let a warm pipe build pressure more slowly.
      const bark = this.blipPeak*(1-.92*this.blipHeat);
      const tail = this.blipTail;
      const still = unit((3100-rpm/rate)/1540);
      // The contact microphone hears the chassis, not the gas
      // leaving the pipe. The lowest case mode follows the mounting
      // stiffness rather than the exact pitch bend on every release.
      const speed = unit(a._prevSpeed/8);
      const structure = still*(1-speed);
      const close = idle*(.61+.39*speed);
      const torque = unit(.4*load + bark + .17*tail);
      if (structure) this.loop("mount","mount",t,
        1.5075*close*structure*(1+.62*torque),
        .94*rate+.06*(a.noteTarget == null ? rpm/900 : note/3600),.24,a.channels.gears,.053);
      this.loop("rest","rest",t,close*still*(4.61-2.92*unit(a._prevSpeed/12))*
        (1-.35*load+1.02*bark+(.09+.37*this.blipHeat)*tail),
        (a.noteTarget == null ? rpm/760 : note/3040),0,a.channels.exhaust,bark>.03 ? .018+.031*this.blipHeat : .054);
    }
    const rotating = cabin && a._prevSpeed > 3 ? awake*balance*load*(1-impact)*(a._misfireMul ?? 1) : 0;
    // Cutting ignition does not stop the crank. The lower firing order
    // also comes through the crankcase while the pipe goes quiet.
    const carried = rotating*(a._cutting ? .36*(1-.44*this.cutFlow) : .43*gap*(1-.74*held));
    this.loop("power","power",t,idle+carried+flow*(tv ? 1.29+1.34*away : cabin ?
      (1-parked)*(1.31-.42*loaded-.095*hard+.45*push) +
      parked*(1.81-.27*loaded-.08*hard+.21*push) + pumping*(.51+1.17*(1-coast)**2*(1-level)) : 1.14)*(1-.47*level)*(1-(.83-.74*held)*shift),
      note/6000,0,a.channels.exhaust);
    // Structure-borne strain persists while the shafts spin. The
    // donor's pitched lines were removed before the loop was cut.
    if (cabin && awake && !a._stall && !a.carDead) {
      // A short burst of structure-borne sound follows the suspension
      // travel on that side of the tub, independently of the spark.
      const travel = a._cornerDComps;
      const left = travel ? Math.abs(travel[0])+Math.abs(travel[2]) : 0;
      const right = travel ? Math.abs(travel[1])+Math.abs(travel[3]) : 0;
      const movement = unit((left+right-.07)*3)*unit(a._prevSpeed/12);
      // The engine is still coupled on overrun. Carry the vibration
      // through the gears bus, independent of the exhaust duck.
      const driven = unit((a._prevSpeed-7)/22);
      const caseLevel = awake*balance*(.17+.18*this.charge+.13*push+.18*pumping+
        driven*(.26+.27*(1-load))+1.18*movement)*
        (1-.46*impact)*(1-.24*gap)*(a._misfireMul ?? 1);
      const side = -.12+.59*movement*(right-left)/(left+right+.02);
      this.loop("case","case",t,caseLevel,rate*(.51+.10*level+.41*unit(a._prevSpeed/60)),side,a.channels.gears,movement>.23 ? .021 : .095);
    }
    // The case still turns through a torque cut. On the overrun the
    // lower order outlasts the short rush of compressed air.
    // The mechanical order is still transmitted through the tub while
    // wet contact noise covers the direct sound of the exhaust.
    // The structure continues to vibrate after the initial load dip.
    // Follow its short rebound independently of the exhaust and gears.
    const response = this.wash && cabin ? unit((this.crushAt+.36-t)/.46)*this.shock*this.wash : 0;
    const caseFlow = (pressure*(cabin ? 1-.68*inletTail : 1) + awake*balance*(.54*coupled*(1-.76*this.cutFlow)*(1-impact) + .22*impact*unit(this.wash) +
      .37*response*(1-impact)*unit(1-load))) * (1-(.69-.55*held)*gap*gap);
    this.loop("block","block",t,caseFlow*(cabin ? (1-parked)*(.96-.52*this.charge-.16*slow+.14*shift)+
      parked*(1.14-.33*this.charge-.25*slow+.04*shift)+.29*pumping*(1-load)*(1-coast)**2+.96*impact : tv ? 1.46+1.9*away : .95),
      // The short case resonance drops under the impulse. Keep the
      // combustion order on measured RPM throughout.
      note/10200*(1-.105*impact),0,a.channels.exhaust);
  }
  // Keep hysteresis current even while recorded layers are suspended.
  lockEdge(c,lock,scuff) {
    const bit = 1 << c;
    const attack = lock > .42 && !(this.locked & bit);
    if (!scuff || !(lock > .14)) this.locked &= ~bit;
    else if (attack) this.locked |= bit;
    return attack && !!scuff;
  }
  // Each front wheel follows its own path across the same road.
  // Advance once per frame from speed, with no pedal or RPM input.
  texture(c,t,speed,rate) {
    if (this.roadAt !== t) {
      const dt = t-(this.roadAt ?? t);
      this.roadAt = t;
      if (dt>0 && dt<.2) this.distance += dt*speed*rate;
    }
    // Interpolate patches of changing aggregate down each wheel path.
    // Adjacent contact patches agree at the seam. The wheels can cross
    // it while torque is cut, or coast through it with the pedal shut.
    const x = this.distance/13 + .47*c, k = Math.floor(x), u = x-k;
    const a = grain(k,c), b = grain(k+1,c);
    return 1 + .39*(a+(b-a)*u*u*(3-2*u));
  }
  rollingBed(c,x,t,rate,mix,v) {
    // Share the quiet asphalt bed between axles. Restore the local
    // road bed on the rear wheel when it slips under power.
    const road = c>=2 && x.material==="freshAsphalt" && !x.spin ? null : paths[x.material];
    if (road && x.load > 0) {
      if (!this.wait.ground) this.warm("ground");
      const pressure = unit(x.load/1900)*unit(x.speed/7)*(1+unit(1-rate)*2);
      // Keep a rolling floor underneath a slide or rear wheelspin.
      const asphalt = x.material === "freshAsphalt";
      // Coarser stretches change the spacing of the tread impacts.
      // This recording has a strong low line. Small, smooth changes in
      // contact spacing stop both front tyres holding adjacent notes.
      const patch = asphalt && c<2 ? this.texture(c,t,x.speed,rate) : 1;
      const rolling = asphalt ? (1.42+1.65*v+.31*unit(x.slip-.7)) *
        patch : 1;
      this.loop(c,road[0],t,pressure * mix * road[1] * (.5+v) * rolling,
        (.48+.94*v)*rate*road[2]*(1+c*.021+.135*(patch-1)),x.side,this.a.channels.road);
    }
  }
  contact(c,x,t,rate,mix,scuff) {
    const a = this.a, v = unit(x.speed/75), side = x.side;
    this.rollingBed(c,x,t,rate,mix,v);
    if (c>=2 && x.load && x.material==="gravel") this.loop(8+c,"chips",t,.3*mix*unit(x.speed/9),
      (.82+.48*v)*rate,-side*.72,a.channels.road);
    // Hysteresis stops ABS chatter from repeatedly starting the same
    // squeak. A lifted wheel or a released brake re-arms that corner.
    const attack = this.lockEdge(c,x.lock,scuff);
    if (!scuff || !this.buffers.contact) return;
    const slip = unit((x.slip-.85)/.79), spin = unit(x.spin), locked = unit(x.lock);
    const warning = Math.max(unit(x.bite),unit(x.preLock));
    const front = !x.rear, drive = Math.max(locked,spin,slip);
    if (!warning && !drive && !x.recovery && !x.wear && !x.graining && !x.blistering && !(x.temperature<72 && x.slip>0)) return;
    // The direct front contact has a short bright rub. Rear contact
    // travels through the chassis and drops in pitch, on the same side.
    // A correction at the limit must not restart both recordings at
    // every crossing. Stay on the current patch until grip has returned.
    const dragging = drive>.43 || (drive>.21 && this.loops.get(4+c)?.name==="drag");
    const texture = dragging ? "drag" : "scrub";
    const wear = unit(x.wear), chip = unit(x.graining), heat = unit(x.blistering);
    const cold = unit((72-x.temperature)/45), hot = unit((x.temperature-100)/36);
    const rough = .19*chip + .18*heat + .19*wear + .15*cold*unit(x.slip);
    const roll = (x.phase || 0)+c*2;
    const flutter = 1 + (drive || chip ? (.08*drive+.37*chip)*Math.sin(roll) : 0)
      + drive*(.085+.075*locked)*(x.pulse || 0);
    const k = (front ? 1.01 : .59+.118*spin) * (1+.23*cold-.24*hot+.23*chip-.19*heat);
    const torn = wear || chip || heat ? .5+.5*Math.cos(roll) : 0;
    // Grip repeatedly breaks and recovers near peak slip. Let the
    // wavering recorded squeal through as the footprint tears away.
    const shear = unit((x.slip-1)/1.3) * (1-locked) * (1-spin);
    // The rear recording bypasses the synthesized tyre trim. Let the
    // warning speak first, then make space for the engine under power.
    const unwind = unit(x.unwind);
    const driven = front ? 0 : Math.max(unit((spin-.16)*3),unwind);
    const settle = unit(x.recovery)*(1-drive);
    const level = rough + .32*warning*(1-.74*unwind) + .32*settle +
      drive*(.40+.15*locked+.17*spin+.11*shear)*(1-.39*driven);
    const chatter = 1 + (wear || chip ? (3.1*wear+1.8*chip)*torn**6 : 0) +
      (heat ? 2.35*heat*(1-torn)**4 : 0);
    if (attack) {
      this.hit("lock",t,.032*scuff*locked,(front ? 1.16 : .89)*rate*(.94+.21*v+.026*c),side,a.tyreRadio);
    }
    // Slip changes the strength of this broadband layer far more than
    // its pitch. Keep neighbouring contact patches out of unison.
    this.loop(4+c,texture,t,scuff*level*flutter*chatter,
      k*rate*(.78+.34*v+.057*spin+.11*shear-.08*locked+.044*(c%2)),side,a.tyreRadio,settle ? .052 : .014);
  }
  rain(t,s,pace,rate,mix) {
    if (!s.rain && !s.water) return;
    if (!this.wait.storm) this.warm("storm");
    const road = this.a.channels.road;
    const gust = 1+.18*Math.sin(t*1.5)+.11*Math.cos(t*4.17);
    // A splash reaches the visor after the near tyre throws it. The
    // drops are still there when wheel spray stops. Use the existing
    // wet glass loop so a missing rain bank stays silent.
    const age = t-this.crushAt+.54;
    const splash = this.wash && age<1.35 ? this.wash*this.shock*this.wallPower*unit((age-.13)/.22)*unit((1.35-age)/.94) : 0;
    this.loop("glass","drops",t,mix*gust*(.99*Math.sqrt(s.rain)+.15*s.rain+1.23*splash),
      rate*(.8+.4*pace-.14*splash),-.24+splash*(this.wallSide+.24),road);
    const hit = this.wash ? this.unload(t)*this.wash*this.wallPower : 0;
    this.loop("spray","sheet",t,mix*(.42+.47*hit)*s.water*pace,
      (.66+.68*pace-.33*hit)*rate,.24,road,hit ? .034 : .13);
  }
  crowd(t,sky,cabin,tv) {
    const a = this.a, prox = sky.stands || 0, burst = unit(a._crowdBurst);
    if (prox && !this.wait.stands) this.warm("stands");
    const newCheer = burst > .18 && this.burst <= .18;
    this.burst = burst;
    const hush = unit(a._crowdMood?.hush);
    for (const v of this.hits) if (cuts[v.name][0] === "stands")
      set(v.level,v.base*prox*(1-hush)*unit((v.end-t)/v.fade),t,.08);
    if (!newCheer || t<this.cheerAt || !prox || hush>.08 || !this.buffers.stands) return;
    this.cheerAt = t+7;
    const pan = sky.standPan, gain = burst * (tv ? 1.03 : cabin ? .12 : .39);
    for (const [name,delay,side,k] of [["ovation",.59,pan,.72],["claps",.12,-pan,.56],["whistle",1.08,pan*.7,.59]]) {
      if (this.hits.size >= 9) break;
      const v = this.start(name,t+delay,1+.031*Math.sin(t+delay),side,a.crowdBus,false,0);
      v.fade = name === "whistle" ? .71 : name === "claps" ? 3 : 1.86;
      v.base = gain*k;
      v.level.value = v.base*prox;
    }
  }
  restoreCrash(t) {
    if (!this.damped) return;
    this.damped.cancelScheduledValues(t);
    this.damped.setValueAtTime(this.normal,t);
    this.damped=null;
  }
  impact(sev,mat,pan,speed=15,dry=1,power=1) {
    const a = this.a, t = a.ctx.currentTime;
    if (sev < .4 || mat > 4) return;
    const impulse = unit((sev-.38)/.58) * unit((speed-1)/13) * (mat===0 ? .52 : 1);
    if (!impulse || (t < this.crushAt && impulse <= this.shock)) return;
    const fresh = t >= this.crushAt;
    this.wash = mat===1 || mat===2 ? unit(a._wet) : 0;
    this.wallSide = Math.max(-1,Math.min(1,pan||0));
    this.wallPower = power;
    this.shock = impulse;
    this.crushAt = t+.54;
    if (!fresh || (mat!==1 && mat!==2)) return;
    const side = this.wallSide;
    // With no wall recording the crash synthesizer already supplies
    // the leading crack. Leave space for the chassis to answer it.
    const synthetic = unit((dry-.2)/.8), water = this.wash;
    // The wet contact has three coincident attacks. Make space on the
    // synthetic branch only, leaving the initial impulse and tail distinct.
    const crash = a.crashOwn?.gain;
    if (crash && synthetic*water*impulse>.1) {
      if (this.damped!==crash) this.normal=crash.value;
      this.damped=crash;
      crash.cancelScheduledValues(t);
      crash.setTargetAtTime(this.normal*(1-.58*synthetic*water*impulse),t,.006);
      crash.setTargetAtTime(this.normal,t+.18,.11);
    }
    // With the direct strike already present, let the lower flex of
    // the structure follow it. The fallback already models the flex.
    const body = water*(1-synthetic);
    this.hit("crumple",t+.033+.022*synthetic,(.395-.19*synthetic)*sev*power*(dry+.19*body)*(1-.43*water*synthetic),
      .79+.18*sev-.11*synthetic-.29*body,side,a.impactBus);
    // The dry mix controls the direct hit. A second, lower shiver
    // reaches the driver through the tub even with a recorded strike.
    if (impulse>.34) {
      this.hit("rattle",t+.094+.057*synthetic,(.35+.18*water)*impulse*power,
        .83-.17*impulse-.06*water,.52*side,a.impactBus);
      // Water displaced at the barrier arrives just behind the hard hit.
      // Keep it on the struck side and in the same limited impact bus.
      if (water && this.buffers.storm)
        this.hit("sheet",t+.116,.43*water*impulse*power,.61+.24*unit(speed/35),side,a.impactBus);
    }
  }
}
