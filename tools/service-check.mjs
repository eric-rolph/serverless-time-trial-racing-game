// Measure the actual pit-stop events without driving a car or playing
// anything through the host machine's output.
export async function checkService({ hz, cabin, error, damage, wait, warm, alternate = false, variant = 0 }) {
  const { EngineAudio } = await import("/js/audio.js");
  const { PitLaneManager } = await import("/js/pit-lane.js");
  const { PitCrew } = await import("/js/pit-crew.js");
  const { WheelWork } = await import("/js/pit-work-timing.js");
  let now = .15, seed = 371217;
  // Two stereo mix taps plus an independent stereo tap for each of the
  // ten service voices. An adjacent gun must never pass a silent wheel.
  const slots = new Array(10).fill(0);
  const channels = 8 + 2 * slots.length;
  const ctx = new OfflineAudioContext(channels, hz * 8, hz);
  Object.defineProperties(ctx, { currentTime: { get: () => now }, state: { value: "running" } });
  const old = window.AudioContext, random = Math.random;
  window.AudioContext = function() { return ctx; };
  Math.random = () => ((seed = (1664525 * seed + 1013904223) >>> 0) / 4294967296);
  try {
    const audio = new EngineAudio(), events = [];
    audio.start();
    clearInterval(audio._timer);
    await audio.ready;
    audio.setListenerPose(0, 1, cabin ? 0 : -4.8, 0, 0, 1);
    audio.setScene("drive");
    audio.setStill(false);
    audio.setQuality(0);
    audio.masterOut.disconnect(ctx.destination);
    // Separate the sample layer from the complete pre-limiter tool mix.
    const merger = ctx.createChannelMerger(channels);
    function tap(node, i) {
      const split = ctx.createChannelSplitter(2);
      node.connect(split);
      split.connect(merger, 0, i);
      split.connect(merger, 1, i + 1);
    }
    tap(audio.impactBus, 0);
    tap(audio.radioGate, 4);
    tap(audio.impactGate, 6);
    const raw = ctx.createGain();
    tap(raw, 2);
    merger.connect(ctx.destination);
    const tools = audio.service;
    if (warm) {
      tools.audio.trackside.unlocked = true;
      if (!await tools.approach(true)) throw Error("Service bank missing");
    }
    // Simulate the rotation at a later visit without changing the timing.
    const n = variant % 4;
    Object.assign(tools.next, { up: n, rear: n, down: variant % 8, detach: n, seat: n,
      fasten: variant % 8, open: 4 * variant % 6, lock: 4 * variant % 6 });
    const hit = tools.hit.bind(tools);
    tools.hit = function (type, k, cockpit, at, ...args) {
      const ok = hit(type, k, cockpit, at, ...args);
      const record = { type, k, at, pan: args[0], id: null };
      if (ok) {
        const voice = this.voices.at(-1);
        const line = voice.pan ?? voice.cut;
        line.connect(raw);
        const slot = slots.findIndex(end => end <= at);
        if (slot < 0) throw Error("More than ten overlapping tools");
        slots[slot] = voice.end;
        record.end = voice.end;
        record.channel = 8 + 2 * slot;
        tap(line, record.channel);
        record.id = voice.id;
      }
      events.push(record);
      return ok;
    };
    const lane = { base: [0, 0, 0], th0: [1, 0, 0], playerBox: { along: 0, zOff: -4 },
      limitInAlong: -42, limitOutAlong: 40, speedLimitMps: 22.22 };
    const car = { pos: [error, 0, -4], speed: 0, damage, partFlags: damage ? 1 : 0 };
    const work = new WheelWork();
    let fired = false;
    const pit = new PitLaneManager(lane, { serviceEnabled: true,
      onServiceStart: s => audio.playPitService(s.serviceDuration, cabin, true, true),
      onServiceComplete() { if (!fired) audio.playPitDrop(cabin); }
    });
    pit.project = () => ({ along: error, zOff: -4, inPitZone: true, onPitAsphalt: true });
    const s = pit.step(0, car);
    const start = now, dur = s.serviceDuration;
    const crew = damage ? new PitCrew(1, 1, true) : null;
    const pose = { near: true, x: 0, z: error, yaw: 0, y: .3, v: 0, lift: .095,
      hurt: true, coming: true, serving: true, released: false, unseen: false, prog: 0,
      wingSwap: s.wingSwapActive, serviceDuration: dur,
      corner: s.cornerProg, wheels: [0, 1, 2, 3].map(k => [k & 1 ? -.84 : .84, .43, error + (k < 2 ? 1.3 : -1.3)]) };
    // Stress overlap at the first gun, then check the actual held release
    // separately. Offline scheduling must leave the intercom connected
    // until rendering, even if the virtual stop outlasts the recording.
    let call = 0, engineer;
    if (wait || alternate) {
      const { VoiceClips } = await import("/js/voice-clips.js");
      const { RadioRecordings } = await import("/js/radio-recordings.js");
      const { RaceEngineerDirector } = await import("/js/race-engineer.js");
      const radio = new RadioRecordings(), voiceClips = new VoiceClips(radio).connect(audio);
      engineer = new RaceEngineerDirector({ audio, voiceClips, enabled: true, voiceEnabled: true, ttsEndpoint: "" });
      voiceClips.setMode("full");
      voiceClips.session(true);
      voiceClips.unlock();
      if (!await radio.banks?.warm("v_pitwall_1")) throw Error("Missing pit warning");
      audio.radioBranch.wake(0, 9);
    }
    let tick = 0;
    for (let frame = 1; frame <= Math.ceil((dur + wait + .25) * 60); frame++) {
      now = start + frame / 60;
      const limit = Math.floor(frame / 60 * 400);
      while (tick < limit) {
        pit.step(1 / 400, car, null, wait > 0 && tick < (dur - .3 + wait) * 400);
        tick++;
      }
      if (engineer && !call && (s.unsafeReleaseHold || (alternate && frame === 27))) {
        call = now;
        engineer.update(now + 10, { unsafeReleaseHold: true, inPit: true });
        if (!audio._activeRadioVoiceSrc) throw Error("No recorded pit warning");
      }
      if (!fired && s.serviceElapsed >= dur - .25) {
        fired = true;
        audio.playPitDrop(cabin);
      }
      if (s.state !== "servicing") continue;
      if (crew) {
        pose.prog = s.serviceProgress;
        crew.update(1 / 60, pose);
        work.repair(s, audio, cabin, { x: 0, y: .27, z: error + 2.1 }, false, crew);
      }
      for (let k = 0; k < 4; k++)
        work.step(k, s.cornerProg[k], pit.cornerSeconds(k), audio, cabin,
          { x: k & 1 ? -.958 : .958, y: .395, z: (k < 2 ? 1.3 : -1.3) + error });
    }
    const pcm = await ctx.startRendering();
    const data = Array.from({ length: channels }, (_, i) => pcm.getChannelData(i));
    function measure(pair, start, end) {
      let peak = 0, sum = 0, peakAt = null, n = 0;
      for (let j = Math.ceil(start * hz); j < Math.min(hz * end, pcm.length); j++) {
        const v = Math.max(Math.abs(data[pair][j]), Math.abs(data[pair+1][j]));
        if (v > peak) { peak = v; peakAt = j / hz; }
        sum += v * v;
        n++;
      }
      return { peak, peakAt, rms: Math.sqrt(sum / n) };
    }
    for (const e of events) {
      e.isolated = e.id ? measure(e.channel, e.at, Math.min(e.end, e.at + .09)).peak : 0;
      if (warm !== !!e.id || warm !== (e.isolated > .0001)) throw Error("Tool " + JSON.stringify(e));
    }
    const drop = events.find(e => e.type === "down");
    const repair = events.filter(e => ["detach", "step", "seat", "fasten"].includes(e.type));
    if (damage) {
      const phases = repair.filter(e => e.type !== "step");
      if (phases.map(e => e.type).join() !== "detach,seat,fasten" ||
          repair.length < 4 || repair.length > 13 ||
          phases.some((e, i) => Math.abs(e.at - start - [.25, .85, .897][i] * (dur - .05)) > .023))
        throw Error("Repair timing " + JSON.stringify(repair));
    } else if (repair.length) throw Error("Repair without damage");
    if (events.length !== 19 + repair.length || !drop || Math.abs(drop.at - (start + dur + wait - .25 + .055)) > .025)
      throw Error("Missing or early release " + JSON.stringify(events));
    const mix = measure(0, start, now);
    const active = measure(2, start, now);
    if (!warm && active.peak !== 0) throw Error("Recorded leakage on a cold approach");
    // Do not count a jack as correctly aligned if a duplicate snap played
    // during a traffic hold.
    if (wait && measure(0, start + dur - .16, drop.at - .08).peak > .001)
      throw Error("Early release during the hold");
    if (engineer) {
      const speech = measure(4, call, call + .38), tools = measure(6, call, call + .38);
      if (!call || speech.rms < .01 || speech.peak < .03 || speech.rms <= tools.rms ||
          (alternate && tools.peak < .001)) throw Error("Pit warning masked " + JSON.stringify({ call, speech, tools }));
    }
    return { hz, dur, cabin, wait, warm, bytes: tools.banks?.bytes ?? 0, events, active, mix };
  } finally {
    window.AudioContext = old;
    Math.random = random;
  }
}
