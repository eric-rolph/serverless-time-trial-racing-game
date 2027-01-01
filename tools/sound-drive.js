import {EngineAudio, MIX} from "/js/audio.js";
import {materials, controls} from "/js/sound-detail.js";
export {materials,controls};
export const states = ["cold","window","hot","graining","blistered","worn","slight slip","sliding","locked","spinning"];
export const sky = ["dry","drizzle","steady","heavy","cloudburst","drying"];
export const modes = ["road","power","stands","radio","controls","replay","night","stress"];
const ramp = n => Math.max(0,Math.min(1,n));
export async function init({mask = false} = {}) {
  const a = new EngineAudio();
  a.start();
  await Promise.all([a.ready,a.detailReady]);
  if (!a.detail) throw Error("Detail module failed");
  a.setScene("drive");
  a.setStill(false);
  await Promise.all([a.detail.controls.warm(),a.detail.motion.warm(),
    ...["contact","ground","storm","stands"].map(k=>a.detail.field.warm(k))]);
  const radio = await a.ctx.decodeAudioData(await (await fetch("/radio/v_immediate_1.mp3")).arrayBuffer());
  const wheels = Array.from({length:4},()=>({compression:.05}));
  Object.assign(a._pose,{set:true,x:0,y:3,z:9});
  a.setCrowdZones({stands:[{x:-24,z:15,rx:1,rz:0,fx:0,fz:-1,halfL:18,depth:9},
    {x:27,z:24,rx:1,rz:0,fx:0,fz:-1,halfL:14,depth:8}]});
  a.trackside.unlocked=true;
  if (!mask && a.trackside.open()) {
    await Promise.all(["turnstiles","applause","ovation"].map(key=>a.trackside.banks.warm(key)));
  }
  // Matched trials use one steady, synthetic rival. Exclude unrelated
  // ambient fetches whose timing would give different trials different beds.
  if (mask) a.trackside.unlocked=false;
  let last, duck = false, voice, cheer = false;
  return {a, step(o,t,dt,frame) {
    const mode = o.mode || "road", cabin = o.camera || "cockpit";
    const stand = mode === "stands", busy = mode === "stress", power = mode === "power" || mode === "night";
    const panel = mode === "controls", tv = cabin === "tv", radioOn = busy || mode === "radio" || mask;
    if (last !== mode) {
      last = mode;
      a.setScene(mode === "replay" ? "replay" : "drive","drive");
      a.setListening(mode === "night" ? "night" : "headphones");
      a.setMix(o.isolate || panel ? {...MIX,exhaust:0,intake:0,gears:panel ? 1 : 0,crowd:stand ? 1 : 0} : MIX);
      voice = false;
    }
    if (frame) {
      // Replay the kernel's actual oval contact and drive inputs.
      // Keep the constant-speed stress test separate to isolate the mix.
      const {state,gas,brake,rpm,gear,load,util,surface,temp,rotors,hits} = frame;
      for (const {ev,prev} of hits) {
        const severity = Math.min(1.5,Math.max(.16,ev.approachSpeed/22));
        a.vehicleImpact(ev,severity,prev);
        if (!a.contacts.shots.some(v=>v.id.startsWith("s_concrete_")))
          throw Error("Wet practice collision missed the concrete recording");
      }
      const sim = {rpm:()=>rpm,gear:()=>gear,tireLoad:i=>load[i],tireUtilization:i=>util[i],
        tireSurface:i=>surface[i],tireTemp:i=>temp[i]};
      if (rotors?.omega && state.tick!==rotors.tick) throw Error("stale rotors at "+state.tick);
      if (o.lookForward && !o.listener) a.setListenerPose(state.pos[0],state.pos[1]+.95,state.pos[2],0,0,1);
      if (o.listener) a.setListenerPose(...o.listener.ear,...o.listener.forward);
      a.update(state,gas,sim,dt*1000,!!o.countdown,false,brake,cabin,1,null,1,null,frame.wallProx ?? 0,null,{
        allowRevOnGrid:!!o.countdown,gridRpm:o.countdown?rpm:undefined,pitAsphalt:!!o.pitAsphalt,
        draftLevel:frame.draftLevel,draftPan:frame.draftPan,
        rotors,partFlags:frame.partFlags,redlineRpm:o.redline,physicalRpm:o.redline>=10000,wheelSurfaces:surface,
        weather:o.dry ? {rain:0,waterDepth:0,wind:2,direction:.5,spray:0} : {rain:.72,waterDepth:1,wind:8,direction:.5,spray:.72}
      });
      return rpm;
    }
    const speak = radioOn && t >= 1.2 && t <= 1.35 + radio.duration;
    if (duck !== speak) a.setRadioDuck(duck = speak);
    if (speak && !voice) {
      if (!a.playRadioVoiceBuffer(radio,{recording:"v_immediate_hold_now"})) throw Error("Silent radio");
      voice = true;
    } else if (!speak) voice = false;
    // The state gallery jumps between presets. These continuous drives
    // exercise the approach to the limit, a correction and the return to grip.
    const bend = mode === "bend", stop = mode === "braking", coast = mode === "coast";
    const exit = ramp((t-3.36)/.72) - ramp((t-4.18)/1.08);
    const spin = bend ? exit * (.28+.06*Math.sin(11*t)) : 0;
    const speed = coast ? 47+6*ramp(t/1.7)-17*ramp((t-1.7)/3.3)+3*ramp(t-5)
      : bend ? 38-8*ramp(t/2.9)+12*ramp((t-3.25)/2.75)
      : stop ? 52-28*ramp((t-.55)/3.65)-3*ramp((t-4.2)/1.8)
      : panel ? 0 : (o.speed ?? 155)/3.6 * (power ? .57+.64*ramp(t/3.7)-.43*ramp((t-4)/1.6) : 1);
    const rain = o.sky==="drying" ? 1-ramp(t/.95) : [0,.11,.42,.72,1,0][sky.indexOf(o.sky)] || 0;
    const waterDepth = o.sky === "drying" ? 1-ramp(t/5) : rain;
    const rpm = power ? 5400+6450*ramp(t/2)-2590*ramp((t-2)/.08)+2770*ramp((t-2.1)/1.5)-5140*ramp((t-4)/1.6)
      : panel ? 900 : Math.min(11780,1700+speed*154);
    const gas = coast ? .91*(1-ramp((t-1.62)/.16))+.095*ramp((t-3.9)/.6)+.48*ramp((t-4.95)/.6)
      : bend ? .32-.25*ramp(t/1.2)+.8*ramp((t-3.14)/.77)-.51*ramp((t-4.15)/.32)+.36*ramp(t-5)
      : stop ? .32*(1-ramp((t-.3)/.22)) : power ? (t<4 ? .98 : 0) : panel ? 0 : stand ? .95 : .48;
    const gear = power && t<2 ? 3 : 4;
    const state = {tick:Math.floor(a.ctx.currentTime*400),speed,wheels,pos:[speed*(t-3),1,0],linVel:[speed,0,0]};
    const active = o.tyre, temp = active==="cold" ? 27 : active==="hot" ? 137 : 88;
    const condition = {temperature:temp,wear:+(active==="worn"),graining:+(active==="graining"),blistering:+(active==="blistered")};
    const brake = stop ? .94*ramp((t-.55)/1.6)-.58*ramp((t-2.79)/.48)-.36*ramp((t-3.8)/.86)
      : bend ? .26*(ramp(t/.6)-ramp((t-1)/.72))
      : mask ? .28+.42*ramp((t-.36)/1.5) : active === "locked" || power && t>4.1 ? .84 : 0;
    wheels.forEach((w,i) => {
      const on = o.corner == null || o.corner === i;
      w.slipAngle = !on ? 0 : o.probe ? .136*ramp((t-.5)/1.5) : active === "sliding" ? .205+.028*Math.sin(t*5) :
        active === "slight slip" ? .108 : active && states.indexOf(active)<6 ? .079 : 0;
      const baseline = .023 + .014*ramp(t);
      // Front or rear, both sides have equal pedal and wheel load. Identical
      // pressure before the valve intervenes. The threshold is reached at 2 s.
      const lock = waterDepth>.35 ? .18 : .24;
      w.slipRatio = mask ? -(!on ? baseline : baseline+(lock-baseline)*ramp((t-.44)/1.56)**1.45 + (o.abs ? -.072 : .58)*ramp((t-2)*4)) : !on ? 0 : active==="locked" && i<2 ? -.92*ramp(t*3.7) : active==="spinning" && i>=2 ? .49+.17*Math.sin(t*12) : 0;
      if (bend) {
        const turn = ramp((t-.45)/1.32)-ramp((t-2.04)/1.4);
        w.slipAngle = turn * (i<2 ? .222-.024*i : .076) + exit * (i>=2 ? .126 : .06);
        w.slipRatio = i>=2 ? spin : -.15*brake;
        w.compression = .05+(i%2 ? -.014 : .014)*turn;
      }
      if (stop) {
        const lockup = ramp((t-1.82)/.51)-ramp((t-2.82)/.44);
        w.slipRatio = -brake*(i===0 ? .205+.82*lockup : i===1 ? .16 : .059);
      }
    });
    const extras = {absEnabled:o.abs ?? !stop,redlineRpm:o.redline || 12000,physicalRpm:!o.redline || o.redline>=10000,deploy:gas,recover:brake,manifold:gas,vent:coast && t>=1.73 && t<1.84 ? .78 : power && t>=4 && t<4.1 ? .95 : 0,camRight:{x:1,y:0,z:0},
      wheelSurfaces:[0,0,0,0],materials:Array(4).fill(o.material || materials[0]),tyres:Array(4).fill(condition),
      weather:{rain,waterDepth,wind:rain*17,direction:Math.sin(t)*1.4,spray:.72,
        flash:rain===1 ? o.flash ?? 1 : null,stormDistance:380,stands:.8}};
    let shaft = o.redline ? rpm*o.redline/12000 : rpm;
    if (bend || stop || coast) {
      // Couple the crank to the selected gear. A stopped front wheel is
      // independent of the two driven wheels and their differential.
      const omega = wheels.map(w=>speed/.33*Math.max(0,1+w.slipRatio));
      extras.rotors={tick:state.tick,omega,pressure:brake};
      shaft = (omega[2]+omega[3])*.5*a._ratios[gear]*60/(2*Math.PI);
    }
    const sim = {rpm:()=>shaft,gear:()=>gear,tireTemp:()=>temp};
    a.update(state,gas,sim,dt*1000,false,false,brake,cabin,waterDepth,tv ? {x:0,y:3,z:9} : null,
      mode==="replay" ? .58 : 1,null,0,null,extras);
    a.updateCrowd(stand || busy ? {excite:.33+.67*ramp(t-1),applause:ramp((t-.6)/2),proximity:.94,pan:-.48,cockpit:+(cabin==="cockpit")} : null,dt);
    if (mask) {
      a.updateRivals([{id:1,dist:18,speed,rpm:5400,throttle:.53,gear:4,doppler:1,pan:.1,x:2,y:1,z:-9}],cabin);
    }
    if (stand && a.trackside.banks) {
      a.trackside.camera = cabin;
      a.trackside.race = true;
      if (t>3.46 && !cheer) a.triggerCrowdCheer("overtake",1,-.55,{x:2,y:1,z:0});
      cheer=t>3.46;
      a.trackside.crowd(a.ctx.currentTime);
      a.trackside.duck(duck);
    }
    if (panel) {
      const i = Math.floor(t/.68);
      if (i<controls.length && i !== a.testClick) a.playControl(controls[a.testClick=i],i%2 ? -1 : 1);
    } else a.testClick = -1;
    if (t>=2.45 && t<2.466) {
      if (o.strike) {
        // Match the live severity scale and use the recorded contact
        // path. Hold the throttle steady to isolate the engine response.
        const speed = 18;
        const hit = {colliderKind:2,material:2,flags:0,approachSpeed:speed,impulse:520*speed,
          localPos:[.46,0,1.54],worldPos:state.pos};
        a.vehicleImpact(hit,speed/22,state);
        if (!a.contacts.shots.some(v=>v.id.startsWith("s_concrete_")))
          throw Error("Recorded collision fell back to synthesis");
      } else if (busy) a.impact(.93);
    }
    return shaft;
  }};
}
