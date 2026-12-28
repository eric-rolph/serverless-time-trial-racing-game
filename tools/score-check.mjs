// In a browser page on the game origin. Record the real music output and
// world buses separately. No sound goes to the testing machine's speakers.
export async function checkScore(hz) {
  const { EngineAudio } = await import("/js/audio.js");
  const { Music } = await import("/js/music.js");
  const { SessionScore } = await import("/js/session-score.js");
  const { Aftermath } = await import("/js/aftermath.js");
  const states = [
    "menu", "grid", "lights", "drive", "pause", "results", "technical",
    "finish", "red", "pause", "replay", "results", "menu", "new",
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
      const view = ({new:"menu", technical:"replay", finish:"replay", lights:"grid", red:"replay"})[label] ?? label;
      const cue = score.cue(view, after, null, false, label === "lights" ? 2500 : 0, label === "finish");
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
  if (rows.length !== 14) throw new Error("Incomplete soundtrack sequence");
  for (const [i, r] of rows.entries()) {
    const audible = [0, 1, 4, 5, 7, 13].includes(i);
    if (audible ? !(r.music > .0001) : r.music !== 0)
      throw new Error(r.state + " music peak " + r.music);
    if ([2, 3, 6, 8, 10].includes(i) && !(r.world > .001))
      throw new Error("Lost track audio during " + r.state);
  }
}
