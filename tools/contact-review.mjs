// Reproducible, silent Chrome review. No live game, device or private sources.
// Each take is measured after its actual filters, pan and envelope, before it
// joins the impact bus. Blind WAVs come from the unmodified final stereo mix.
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright";

const { values } = parseArgs({ options: {
  output: { type: "string" }, seed: { type: "string", default: "593" },
  rate: { type: "string", default: "48000" }, fallback: { type: "boolean" },
} });
const hz = Number(values.rate), seed = Number(values.seed);
assert.ok([44100, 48000].includes(hz) && Number.isSafeInteger(seed));
const root = fileURLToPath(new URL("../worker/public/", import.meta.url));
const output = values.output && resolve(values.output);
if (output) await mkdir(join(output, "blind"), { recursive: true });

function wav(base64) {
  const pcm = Buffer.from(base64, "base64");
  const head = Buffer.alloc(44);
  head.write("RIFF"); head.writeUInt32LE(pcm.length + 36, 4);
  head.write("WAVEfmt ", 8); head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); head.writeUInt16LE(2, 22);
  head.writeUInt32LE(hz, 24); head.writeUInt32LE(hz * 4, 28);
  head.writeUInt16LE(4, 32); head.writeUInt16LE(16, 34);
  head.write("data", 36); head.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([head, pcm]);
}

async function session({ hz, seed, fallback, save }) {
  const { EngineAudio } = await import("/js/audio.js");
  const { CONTACTS } = await import("/js/contact-catalog.js");
  const { FieldVoice } = await import("/js/field-sound.js");
  const { carContact } = await import("/js/rival-dynamics.js");
  const ids = Object.values(CONTACTS).flatMap(b => Object.keys(b.clips));
  let rand = seed;
  const random = () => ((rand = (Math.imul(rand, 1664525) + 1013904223) >>> 0) / 4294967296);
  // Alternate passes, then a pair of near misses. Both wall conventions are
  // used. Each steel pass crosses several interlocking Armco segments.
  const scenes = [], barriers = [];
  let frames = 0;
  function add(kind, normal, duration = 0, debris = false) {
    const i = scenes.length, side = i % 2 ? 1 : -1;
    const speed = Math.round(20 + random()*32);
    const x = i * 18;
    // The two cars must still physically overlap. A 10 m/s difference
    // cannot support several seconds of side-by-side panel contact.
    const slip = 4 + 7*random();
    if (kind === 9 && duration) duration = Math.min(duration, 6.4/slip);
    const length = Math.max(180, Math.round(60*(duration + 1.5)));
    const start = 32 + Math.floor(10*random());
    const end = start + Math.round(60*duration);
    const same = !normal && !duration;
    const camera = ["helmet", "chase", "cockpit"][i%3];
    scenes.push({ kind, normal, speed, side, duration, debris, same, camera, x,
      frames, length, start, end, slip });
    frames += length;
    if (kind === 1 || kind === 2) {
      const steel = kind === 1;
      for (let z = 0; z <= (duration+1)*speed; z += 12) {
        barriers.push({ kind, pos: [x+side*1.145,.6,z], yaw: steel ? -Math.PI/2 : 0,
          half: steel ? [6.08,.6,.2] : [.2,.6,6.08] });
      }
    }
  }
  for (const v of [1,3,1.5,3.6,2.3,3.9,1.8,2.7,5.4,7.5,10.6,15.5]) add(9, v + random()*.5);
  for (const k of [1, 2, 0]) {
    add(k, 6 + random()*2, 0, true);
    add(k, 17 + random()*5, 0, true);
  }
  for (let i = 0; i < 5; ++i) for (const k of [1, 2, 9]) {
    if (i === 4 && k === 9) continue;
    const normal = !i ? .19 : (k === 9 ? 1.3 : 3.5) + 2*random();
    add(k, normal, i <= 1 ? 5.8 : .7 + random()*.85);
  }
  add(1, 0);
  add(9, 0);
  // A fresh side tap and a loaded guardrail scrape with falling hardware.
  add(9, 2.5);
  add(1, 10.8, 5.6, true);

  const channels = 16, ctx = new OfflineAudioContext(channels, Math.ceil(hz*frames/60), hz);
  let now = 0;
  Object.defineProperties(ctx, { currentTime: { get: () => now }, state: { value: "running" } });
  if (fallback) Object.defineProperty(ctx, "audioWorklet", { value: null });
  window.AudioContext = function() { return ctx; };
  const a = new EngineAudio(), contacts = a.contacts;
  a.start();
  clearInterval(a._timer);
  await a.ready;
  await a.rivalsReady;
  if (!!a.engine === !!fallback) throw Error("Unexpected synthesis path");
  if (a.incident) a.incident.seed = seed & 0xffff;
  a.trackside.unlocked = true;
  contacts.options = { compact: false };
  for (let i = 0; i < Object.keys(CONTACTS).length; i++) {
    now = .3*i;
    contacts.warm(now);
    await Promise.all([...contacts.banks.jobs.values()].map(j => j.result));
  }
  now = 0;
  contacts.world(barriers);
  if (contacts.banks.failures) throw Error("Bank decode failed");
  const master = ctx.createChannelMerger(channels);
  master.connect(ctx.destination);
  function stereo(node, index) {
    const pair = ctx.createChannelSplitter(2);
    node.connect(pair);
    pair.connect(master, 0, index);
    pair.connect(master, 1, index+1);
  }
  a.masterOut.disconnect(ctx.destination);
  stereo(a.masterOut, 0);
  const contact = ctx.createGain();
  stereo(contact, 2);
  stereo(a.impactGate, 14);
  const heard = [], original = FieldVoice.prototype.place;
  FieldVoice.prototype.place = function(t, ...args) {
    if (this.first == null && ids.includes(this.id)) {
      const node = this.pan ?? this.cut;
      node.connect(contact);
      const tap = ctx.createGain(), slot = 4 + heard.length % 10;
      tap.channelCountMode = "explicit";
      tap.channelCount = 1;
      node.connect(tap).connect(master, 0, slot);
      heard.push({ t, slot, id: this.id });
    }
    return original.call(this, t, ...args);
  };
  const state = { wheels: Array.from({ length: 4 }, () => ({ compression: .05, slipRatio: 0, slipAngle: 0 })),
    pos: [0,.5,0], quat: [0,0,0,1], linVel: [0,0,0] };
  const sim = { rpm: () => 3800 + 40*state.speed, gear: () => Math.floor(state.speed/12) + 1 };
  for (const scene of scenes) {
    const { x, side, normal, speed, kind, start, end, length, same, slip, camera } = scene;
    const car = kind === 9, long = end > start;
    let z = -speed*start/60;
    for (let j = 0; j < length; ++j) {
      const f = scene.frames + j;
      now = f/60;
      const contactFrame = j >= start && j < end;
      const elapsed = Math.max(0, (j-start)/60);
      state.tick = Math.floor(400*now);
      state.speed = speed * (1 - Math.min(.45, .08*elapsed + .014*normal*Math.min(1, elapsed*5)));
      state.linVel[2] = state.speed;
      state.linVel[0] = contactFrame ? side*.16 : 0;
      state.pos[0] = x - side*(car || (!same && contactFrame) ? 0 : .11);
      state.pos[2] = z;
      const close = j === start;
      if (close || (car && contactFrame)) {
        const v = close ? normal : elapsed < .24 || normal < .5 ? .24 : .61;
        const h = {
          colliderKind: kind, material: car ? 1 : kind,
          impulse: v*(car ? 435 : 760), approachSpeed: v,
          worldNormal: [-side,0,0], worldPos: [x + side*.93,.6,z],
          localPos: [side*.93,.1,car && v >= 13 ? 1.8 : .4],
        };
        if (car) {
          state.linVel[0] = side*v;
          const dz = long ? (.5*scene.duration-elapsed)*slip : v >= 13 ? 3.6 : 0;
          const other = { pos: [x+side*1.88,.5,z+dz], vel: [0,0,state.speed-(long ? slip : 0)], yaw: 0, yawRate: 0 };
          const pair = {};
          if (!carContact({ pos: state.pos, vel: state.linVel, yaw: 0, yawRate: 0 }, other, pair))
            throw Error("Car contact edges no longer meet");
          h.colliderId = 0x40000001;
          h.impulse = pair.impulse;
          h.approachSpeed = pair.approach;
          h.worldNormal = [pair.jx/pair.impulse,0,pair.jz/pair.impulse];
          h.worldPos = [pair.x,.5,pair.z];
          h.localPos = [pair.x-x,0,pair.z-z];
          a.vehicleImpact(h, Math.max(.16, v/22), state, other);
        } else if (v >= 2.2) a.vehicleImpact(h, Math.max(.16, v/22), state);
      }
      if (scene.debris && j === start+30) a.debrisBounce(.62, kind, -.7*side);
      a.update(state, elapsed > 0 && elapsed < .6 ? .18 : .67, sim, 1000/60, false, false, 0, camera);
      z += state.speed/60;
    }
  }
  FieldVoice.prototype.place = original;
  const pcm = await ctx.startRendering();
  const data = Array.from({ length: channels }, (_, i) => pcm.getChannelData(i));
  const db = value => Math.round(100*Math.log10(Math.max(1e-14,value)))/10;
  function level(channel, lo, hi) {
    let sum = 0;
    for (let i = lo; i < hi; ++i) sum += data[channel][i] ** 2;
    return db(sum/(hi-lo));
  }
  function maximum(channel, lo, hi) {
    let peak = 0;
    for (let i = lo; i < hi; ++i) peak = Math.max(peak, Math.abs(data[channel][i]));
    return peak;
  }
  for (const h of heard) {
    const lo = Math.round(h.t*hz), hi = lo + Math.round(hz * .32);
    h.rms = level(h.slot, lo, hi);
    h.peak = maximum(h.slot, lo, hi);
  }
  const order = scenes.map((_,i) => i+1);
  for (let i = scenes.length-1; i > 0; --i) {
    const j = Math.floor(random()*(i+1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  for (const [i, s] of scenes.entries()) {
    const at = j => Math.round(hz*(s.frames+j)/60);
    const lo = at(0), hi = at(s.length);
    s.file = String(order[i]).padStart(2, "0") + ".wav";
    s.voices = heard.filter(h => h.t >= s.frames/60 && h.t < (s.frames+s.length)/60);
    s.peak = Math.max(maximum(0,lo,hi),maximum(1,lo,hi));
    s.engine = level(0, at(7), at(s.start-1));
    s.attack = [2,3].map(c => level(c, at(s.start), at(s.start+15)));
    // The first 50 ms versus the following 280 ms, including the procedural
    // response. A full-scale attack can drown out the sound of the material.
    s.initial = [14,15].map(c => level(c, at(s.start), at(s.start+3)));
    s.body = [14,15].map(c => level(c, at(s.start+3), at(s.start+20)));
    if (s.duration) {
      s.rub = [];
      for (let j = s.start+20; j+6 <= s.end; j += 6) {
        s.rub.push(Math.max(level(2,at(j),at(j+6)),level(3,at(j),at(j+6))));
      }
      const lanes = s.voices.filter(t => t.id.includes("_loop_")).map(t => t.slot);
      s.tail = Math.max(...lanes.map(ch => level(ch,at(s.end+16),hi)));
    }
    if (save) {
      const bits = new Int16Array(2*(hi-lo));
      for (let i = lo; i < hi; ++i) {
        const fade = Math.min(1,(i-lo)/(hz*.015),(hi-i-1)/(hz*.015));
        for (let c = 0; c < 2; c++) bits[(i-lo)*2+c] = Math.round(32767*fade*data[c][i]);
      }
      const bytes = new Uint8Array(bits.buffer);
      let result = "";
      for (let i = 0; i < bytes.length; i += 16384) result += String.fromCharCode(...bytes.subarray(i,i+16384));
      await window.saveCase(s.file, btoa(result));
    }
  }
  return { hz, seed, fallback, ids, scenes, decodedBytes: contacts.banks.bytes };
}

// A worklet loads its own dependencies outside page interception. Serve
// only the local modules and public recordings, only over loopback.
const server = createServer(async (req, res) => {
  const path = req.url;
  if (path === "/") return res.writeHead(200, { "content-type": "text/html" }).end("<title>Offline contact review</title>");
  if (!/^\/(js\/[\w-]+\.js|vendor\/[\w.-]+\.js|contacts\/\w+\.mp3)$/.test(path)) return res.writeHead(204).end();
  try {
    const body = await readFile(join(root, path));
    res.writeHead(200, { "content-type": path.endsWith(".js") ? "text/javascript" : "audio/mpeg" }).end(body);
  } catch { res.writeHead(404).end(); }
});
const browser = await chromium.launch({ channel: "chrome", args: [
  "--mute-audio", "--disable-gpu", "--disable-gpu-compositing", "--disable-software-rasterizer",
  "--renderer-process-limit=1", "--disable-background-networking",
] });
try {
  await new Promise((ok, fail) => server.once("error", fail).listen(0, "127.0.0.1", ok));
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("requestfailed", r => console.warn("Failed request", r.url(), r.failure()?.errorText));
  page.on("console", m => { if (m.type() === "error") console.warn(m.text().slice(0, 240)); });
  if (output) await page.exposeFunction("saveCase", (file, data) => {
    assert.match(file, /^\d\d\.wav$/);
    return writeFile(join(output, "blind", file), wav(data));
  });
  await page.goto("http://127.0.0.1:" + server.address().port + "/");
  const result = await page.evaluate(session, { hz, seed, fallback: !!values.fallback, save: !!output });
  if (output) await writeFile(join(output, "key.json"), JSON.stringify(result, null, 2) + "\n");
  const { ids, scenes, decodedBytes } = result;
  const takes = scenes.flatMap(s => s.voices);
  const rendered = new Set(takes.filter(t => t.peak > .001 && t.rms > -62).map(t => t.id));
  const peak = Math.max(...scenes.map(s => s.peak));
  const quietest = Math.min(...scenes.flatMap(s => s.rub ?? []));
  console.log({ hz, seed, fallback: !!values.fallback, decodedBytes, peak, quietest, scenes: scenes.length,
    packaged: ids.length, started: new Set(takes.map(t => t.id)).size,
    rendered: rendered.size, edits: Array.from(rendered).filter(id => !id.startsWith("s_")).length });
  assert.deepEqual(errors, []);
  assert.equal(ids.length, 50);
  assert.deepEqual(rendered, new Set(ids));
  assert.ok(peak < .9);
  assert.ok(quietest > -65);
  for (const s of scenes) {
    assert.ok(s.engine > -58, "Missing driving bed " + s.file);
    if (s.same) assert.equal(s.voices.length, 0, "Near miss " + s.file);
    else assert.ok(s.attack[s.side < 0 ? 1 : 0] > s.attack[s.side < 0 ? 0 : 1] + 4, "Wrong pan " + s.file);
    if (!s.duration) assert.ok(!s.voices.some(v => v.id.startsWith("panel_")), "Phantom panel rub " + s.file);
    if (s.duration) {
      assert.equal(s.voices.filter(t => t.id.includes("_loop_")).length, 1, "Roll interrupted " + s.file);
      assert.equal(s.voices.filter(t => t.id.startsWith("kiss_")).length,
        Number(s.kind === 9 && s.normal > .5), "Repeated panel knock " + s.file);
      assert.ok(s.tail < -68, "Lingering contact " + s.file);
    }
  }
} finally {
  server.close();
  await browser.close();
}
