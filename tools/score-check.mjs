// In a browser page on the game origin. Record the real music output and
// world buses separately. No sound goes to the testing machine's speakers.
export async function checkScore(hz) {
  const { EngineAudio } = await import("/js/audio.js");
  const { Music } = await import("/js/music.js");
  const { SessionScore } = await import("/js/session-score.js");
  const { Aftermath } = await import("/js/aftermath.js");
  const states = [
    "menu", "grid", "lights", "drive", "pause", "results", "technical",
    "finish", "red", "pause", "replay", "results", "menu", "new", "pause", "resume", "drive",
  ];
  const duration = .75;
  const ctx = new OfflineAudioContext(2, Math.ceil(hz * duration * states.length), hz);
  const Original = window.AudioContext;
  try {
    // Let the offline renderer control suspension and resumption.
    Object.defineProperty(ctx, "state", { value: "running" });
    window.AudioContext = function () { return ctx; };
    const engine = new EngineAudio(), after = new Aftermath(), score = new SessionScore();
    engine.start();
    clearInterval(engine._timer);
    await engine.ready;
    const player = new Music(ctx, engine.musicOut);
    if (!await player.load()) throw new Error("Music worklet unavailable");
    engine.onScene((_, cue) => { engine.musicOn = player.setScene(cue); });
    engine.masterOut.disconnect(ctx.destination);
    const meter = ctx.createChannelMerger(2);
    engine.musicOut.connect(meter, 0, 0);
    engine.playback.connect(meter, 0, 1);
    meter.connect(ctx.destination);
    // Even a late source connected during a scene change must stay silent.
    const late = ctx.createConstantSource();
    late.offset.value = .07;
    late.connect(engine.musicOut);
    late.start(duration * 8 + .06);
    late.stop(duration * 13);
    const world = ctx.createConstantSource();
    world.offset.value = .08;
    world.connect(engine.playback);
    world.start();
    const cues = [];
    function enter(label) {
      if (label === "new") { score.reset(); after.start({}); }
      if (label === "red") after.hurtPeople = 1;
      if (label === "results" && !score.serious) score.finish(false);
      const view = ({new:"menu", technical:"replay", finish:"replay", lights:"grid", resume:"pause", red:"replay"})[label] ?? label;
      const cue = score.cue(view, after, null, false, label === "lights" || label === "resume", label === "finish");
      cues.push(cue);
      engine.setScene(view, cue);
      engine.setStill(false);
      if (score.serious) {
        after.hurtPeople = 0; // subsequent seek or a cleared message
        player.setOn(false);
        player.setOn(true);
      }
    }
    enter(states[0]);
    const changes = states.slice(1).map((name, i) =>
      ctx.suspend((i + 1) * duration).then(() => { enter(name); return ctx.resume(); }));
    const pcm = await ctx.startRendering();
    await Promise.all(changes);
    const peak = (ch, i) => {
      const data = pcm.getChannelData(ch);
      let value = 0;
      for (let k = Math.ceil((i * duration + .04) * hz); k < Math.floor(((i+1) * duration - .02) * hz); k++) {
        value = Math.max(value, Math.abs(data[k]));
      }
      return value;
    };
    return states.map((state, i) => ({ state, cue: cues[i], music: peak(0, i), world: peak(1, i) }));
  } finally { window.AudioContext = Original; }
}

export function validateScore(rows) {
  if (rows.length !== 17) throw new Error("Incomplete soundtrack sequence");
  for (const [i, r] of rows.entries()) {
    const audible = [0, 1, 4, 5, 7, 13, 14].includes(i);
    if (audible ? !(r.music > .0001) : r.music !== 0)
      throw new Error(r.state + " music peak " + r.music);
    if ([2, 3, 6, 8, 10, 16].includes(i) && !(r.world > .001))
      throw new Error("Lost track audio during " + r.state);
  }
}

// Exercise the normal fetch receiver, real decoder, AudioBufferSourceNodes
// and the same output gate as the synthesizer. The analyser sees a separate
// music channel so an engine or radio call cannot hide an unwanted note.
export async function checkCuts(hz) {
  const { EngineAudio } = await import("/js/audio.js");
  const { RecordedScore } = await import("/js/recorded-score.js");
  const states = [
    ["menu", "menu", "opening"], ["menu", "setup", "grid"],
    ["menu", "briefing", "grid"], ["menu", "circuits", "grid"],
    ["grid", "drive"], ["drive", "drive"], ["results", "victory", "win"],
    ["replay", "drive"], ["replay", "cinema", "noon"], ["replay", "drive"],
    ["results", "retirement", "win"], ["results", "results", "classified"],
    ["menu", "credits", "credits"],
    ["pause", "incident"], ["menu", "incident"], ["replay", "incident"],
  ];
  const seconds = 2.2, rows = [];
  const ctx = new OfflineAudioContext(2, Math.ceil(hz * seconds * states.length), hz);
  const Original = window.AudioContext;
  try {
    Object.defineProperty(ctx, "state", { value: "running" });
    window.AudioContext = function () { return ctx; };
    const engine = new EngineAudio();
    engine.start();
    clearInterval(engine._timer);
    await engine.ready;
    engine.masterOut.disconnect(ctx.destination);
    // Both taps carry the same stereo fold-down. Their energy ratio
    // measures the actual radio attenuation independent of the source.
    const taps = ctx.createChannelMerger(2);
    engine.musicOut.connect(taps, 0, 0);
    engine.musicDuck.connect(taps, 0, 1);
    taps.connect(ctx.destination);
    // Omit fallback so a broken path or unplayable master fails the test.
    const score = new RecordedScore(ctx, engine.musicOut, null);
    let menu;
    async function enter(i) {
      const [scene, cue, name] = states[i];
      engine.setScene(scene, cue);
      engine.setStill(false);
      engine.musicOn = score.setScene(cue);
      if (i === 2 || i === 3) engine.setRadioDuck(i === 2);
      await score.serial;
      const voice = score.voice;
      if (name && voice?.path !== "/score/" + name + ".mp3") throw Error("No recording for " + cue);
      if (!name && voice) throw Error("Unexpected music in " + scene);
      if (i === 1) menu = voice;
      if (i === 2 || i === 3) {
        if (voice !== menu) throw Error("Menu loop restarted");
      }
      if (i === 4) menu = null;
      const buffer = voice?.source.buffer;
      const row = { scene, cue, name, rate: buffer?.sampleRate, bytes: buffer ? buffer.length * buffer.numberOfChannels * 4 : 0 };
      if (voice?.source.loop) {
        // Compare the codec boundary against adjacent content across both channels.
        let step = 0, local = 0;
        for (let c = 0; c < buffer.numberOfChannels; c++) {
          const v = buffer.getChannelData(c);
          step = Math.max(step, Math.abs(v[0] - v[v.length - 1]));
          for (let j = 1; j <= .05 * buffer.sampleRate; j++)
            local = Math.max(local, Math.abs(v[j] - v[j-1]), Math.abs(v[v.length-j] - v[v.length-j-1]));
        }
        row.seam = { step, local };
        if (buffer.sampleRate !== 48000 || step > Math.max(.002, local * .7))
          throw Error("Rough loop seam " + name + " at " + hz + " Hz");
      }
      rows.push(row);
    }
    await enter(0);
    const changes = states.slice(1).map((_, i) => ctx.suspend((i + 1) * seconds).then(async () => {
      try { await enter(i + 1); }
      finally { await ctx.resume(); }
    }));
    const [pcm] = await Promise.all([ctx.startRendering(), ...changes]);
    for (const [i, r] of rows.entries()) {
      let peak = 0;
      for (let c = 0; c < 2; c++) {
        const v = pcm.getChannelData(c);
        for (let j = Math.ceil(hz*(i*seconds + (r.name ? 1.38 : .04))); j < hz*((i+1)*seconds - .02); j++)
          peak = Math.max(peak, Math.abs(v[j]));
      }
      r.peak = peak;
      if (r.name && (i === 2 || i === 3)) {
        let raw = 0, mix = 0;
        const before = pcm.getChannelData(0), after = pcm.getChannelData(1);
        for (let j = Math.ceil(hz * (i * seconds + 1.65)); j < hz * ((i + 1) * seconds - .02); j++) {
          raw += before[j] ** 2;
          mix += after[j] ** 2;
        }
        r.ratio = Math.sqrt(mix / raw);
        const expected = i === 2 ? .36 : 1;
        if (!(Math.abs(r.ratio - expected) < .01)) throw Error(r.cue + " radio gain " + r.ratio);
      }
      if (r.name ? !(peak > .0001) : peak !== 0) throw Error(r.cue + " peak " + peak);
      if (r.bytes > 14 * 1024 * 1024 || r.rate > 48000) throw Error("Oversized music buffer");
    }
    return rows;
  } finally { window.AudioContext = Original; }
}
