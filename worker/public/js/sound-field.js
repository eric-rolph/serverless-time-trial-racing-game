// Optional field recordings. The simulation owns pitch, event timing and stereo position.
// A missing file never holds up the car and never plays a stale hit after decoding.
import {cuts} from "./sound-cuts.js";

const unit = x => x > 0 ? Math.min(1,x) : 0;
const files = {
  contact:"/sound-controls/contact.mp3", ground:"/sound-controls/ground.mp3",
  stands:"/sound-controls/stands.mp3", storm:"/sound-controls/storm.mp3"
};
function set(p,value,t,time) {
  if (p._field === value) return;
  p.setTargetAtTime(value,t,time);
  p._field = value;
}

// Materials map to different physical contributors. Keep joint spacing in
// the contact model: the strip recording supplies chassis chatter only.
const paths = {
  freshAsphalt:["road",.061,.96], metal:["road",.11,1.43],
  oldAsphalt:["road",.15,1.08], coarseAsphalt:["road",.25,1.34],
  concrete:["road",.19,.82], polishedAsphalt:["road",.044,.71],
  pavedRunoff:["road",.14,1.24], abrasiveRunoff:["chips",.12,1.23],
  grass:["stalks",.29,1.12], grassGrid:["stalks",.15,1.36],
  artificialTurf:["stalks",.115,1.62], gravel:["stones",.73,.87],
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
    this.cheerAt = this.crushAt = 0;
  }
  warm(name) {
    const a = this.a, ctx = a.ctx;
    if (a.quality >= 2 || !ctx.decodeAudioData || globalThis.navigator?.connection?.saveData) return;
    if (this.wait[name]) return this.wait[name];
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
    set(v.level,0,t,.012);
    v.src.stop(t+.066);
  }
  clear(t) {
    for (const v of this.loops.values()) this.stop(v,t);
    for (const v of this.hits) this.stop(v,t);
    this.loops.clear();
    this.hits.clear();
    this.cheerAt = this.crushAt = this.burst = this.liftAt = 0;
    this.prevGear = this.prevLoad = null;
  }
  start(name,t,rate,pan,dest,loop,offset) {
    const ctx = this.a.ctx, [bank,start,n] = cuts[name];
    const src = ctx.createBufferSource(), p = ctx.createStereoPanner(), g = ctx.createGain();
    src.buffer = this.buffers[bank];
    src.playbackRate.value = rate;
    p.pan.value = pan;
    g.gain.value = 0;
    src.connect(g).connect(p).connect(dest);
    const v = {src,name,level:g.gain,pan:p.pan,end:t+n/48000/rate};
    src.onended = ()=>{
      src.disconnect(); g.disconnect(); p.disconnect();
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
    this.start(name,t,rate,pan,dest,false,0).level.value = gain;
    return true;
  }
  loop(key,name,t,gain,rate,pan,dest,tau=.026) {
    if (!(gain > .003) || !this.buffers[cuts[name][0]]) return;
    let v = this.loops.get(key);
    if (v?.name !== name) {
      if (v) this.stop(v,t);
      const offset = (t*.313 + (Number(key)||0)*.217) % 1;
      this.loops.set(key,v=this.start(name,t,rate,pan,dest,true,offset));
    }
    v.at = t;
    set(v.level,gain,t,tau);
    set(v.src.playbackRate,rate,t,.019);
    set(v.pan,pan,t,.06);
  }
  finish(t) {
    for (const [k,v] of this.loops) if (v.at !== t) {
      set(v.level,0,t,.019);
      if (t-v.at > .16) {
        this.stop(v,t);
        this.loops.delete(k);
      }
    }
  }
  motor(t,load,rate,cabin,tv,balance) {
    const a = this.a, rpm = a.revTarget, awake = unit((rpm/rate-1650)/2100);
    const pressure = awake * balance * (a._cutting ? .29 : .18+.82*load) * (a._misfireMul ?? 1);
    const gear = a.prevGear, level = unit((rpm/rate-3900)/7400);
    if (this.prevGear>0 && gear>this.prevGear && load>.35)
      this.hit("shift",t,.29*balance,rate*1.1,0,a.channels.gears);
    if (this.prevLoad>.59 && load<.27 && level>.36 && !(this.liftAt>t)) {
      this.hit("vent",t,.38*balance*level,rate*1.21,.17,a.channels.intake);
      this.liftAt=t+.61;
    }
    this.prevLoad=load;
    this.prevGear=gear;
    const slow = unit((1-rate)*2);
    // V6 firing at 3/rev, normalized to 300 Hz. A second, lower chassis
    // order is felt through the seat and survives slowed replays.
    this.loop("rasp","rasp",t,pressure*(.3+.67*level+.28*slow)*(tv ? 2.15 : cabin ? .84 : 1.25),
      rpm/6000,.05,a.channels.exhaust);
    this.loop("power","power",t,pressure*(tv ? 1.44 : cabin ? 1.09 : 1.4)*(1-.48*level),
      rpm/6000,0,a.channels.exhaust);
    this.loop("block","block",t,pressure*(cabin ? .73+.61*slow : .38),
      rpm/10200,0,a.channels.exhaust);
  }
  contact(c,x,t,rate,mix,scuff) {
    const a = this.a, v = unit(x.speed/75), side = x.side;
    const road = paths[x.material];
    if (road && x.load > 0) {
      this.warm("ground");
      const pressure = unit(x.load/1900)*unit(x.speed/7);
      this.loop(c,road[0],t,pressure * mix * road[1] * (.5+v),
        (.48+.94*v)*rate*road[2]*(1+c*.021),side,a.channels.road);
    }
    if (x.load && x.material==="gravel") this.loop(8+c,"chips",t,.41*mix*unit(x.speed/9),
      (.82+.48*v)*rate,-side*.72,a.channels.road);
    if (!scuff || !this.buffers.contact) return;
    const slip = unit((x.slip-.85)/.79), spin = unit(x.spin), locked = unit(x.lock);
    const warning = Math.max(unit(x.bite),unit(x.preLock));
    const front = !x.rear, drive = Math.max(locked,spin,slip);
    // The direct front contact has a short bright rub. Rear contact
    // travels through the chassis and drops in pitch, on the same side.
    const texture = drive>.34 ? "drag" : "scrub";
    const wear = unit(x.wear), chip = unit(x.graining), heat = unit(x.blistering);
    const cold = unit((72-x.temperature)/45), hot = unit((x.temperature-100)/36);
    const rough = .18*chip + .15*heat + .11*wear + .15*cold*unit(x.slip);
    const roll = (x.phase || 0)+c*2;
    const flutter = 1 + (.08*drive+.37*chip)*Math.sin(roll) + .22*spin*Math.sin(roll*2);
    const k = (front ? 1.01 : .59) * (1+.23*cold-.24*hot+.23*chip-.19*heat);
    const torn = .5+.5*Math.cos(roll);
    const level = rough + .37*warning + drive*(.52+.09*locked+.24*spin);
    const chatter = 1 + (3.1*wear+1.8*chip)*torn**6 + 2.35*heat*(1-torn)**4;
    if (locked>.21) {
      // A brief stick-release cry above the sustained abrasion. Avoid four
      // long, pitch-coherent copies of the narrow braking squeak.
      const pulse = unit((Math.sin(roll)+.67*Math.sin(roll*2+t*17)-.39)*1.27);
      this.loop(12+c,"lock",t,.24*scuff*locked*pulse,(front ? .79 : .57)*rate*(.94+.21*v),side,a.tyreRadio,.009);
    }
    this.loop(4+c,texture,t,scuff*level*flutter*chatter,
      k*rate*(.67+.29*v+.25*spin-.13*locked+.048*Math.sin(t*15+c)),side,a.tyreRadio,.014);
  }
  rain(t,s,pace,rate,mix) {
    if (!s.rain && !s.water) return;
    this.warm("storm");
    const road = this.a.channels.road;
    this.loop("glass","drops",t,mix*(.37*Math.sqrt(s.rain)+.39*s.rain),rate*(.8+.4*pace),-.24,road);
    this.loop("spray","sheet",t,mix*.42*s.water*pace,(.66+.68*pace)*rate,.24,road,.13);
  }
  crowd(t,sky,cabin,tv) {
    const a = this.a, prox = sky.stands || 0, burst = unit(a._crowdBurst);
    if (prox) this.warm("stands");
    const newCheer = burst > .18 && this.burst <= .18;
    this.burst = burst;
    const hush = unit(a._crowdMood?.hush);
    for (const v of this.hits) if (cuts[v.name][0] === "stands")
      set(v.level,v.base*prox*(1-hush),t,.08);
    if (!newCheer || t<this.cheerAt || !prox || hush>.08 || !this.buffers.stands) return;
    this.cheerAt = t+7;
    const pan = sky.standPan, gain = burst * (tv ? 1.10 : cabin ? .12 : .39);
    for (const [name,delay,side,k] of [["ovation",.35,pan,.65],["claps",.08,-pan,.73],["whistle",.69,pan*.7,.57]]) {
      if (this.hits.size >= 9) break;
      const v = this.start(name,t+delay,1+.031*Math.sin(t+delay),side,a.crowdBus,false,0);
      v.base = gain*k;
      v.level.value = v.base*prox;
    }
  }
  impact(sev,mat,pan) {
    const a = this.a, t = a.ctx.currentTime;
    if (t < this.crushAt || sev < .4 || mat < 1 || mat > 2) return;
    this.crushAt = t+.46;
    this.hit("crumple",t+.019,.42*sev,.71+.16*sev,Math.max(-1,Math.min(1,pan||0)),a.impactBus);
  }
}
