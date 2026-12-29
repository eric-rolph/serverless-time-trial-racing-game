// The score shares one output gate with the worklet. The gate belongs to
// EngineAudio so even an outstanding decode cannot reopen a serious scene.
const tracks = {
  opening: { path: "/score/opening.mp3", level: .89, next: "menu" },
  menu: { path: "/score/grid.mp3", loop: true, level: .84 },
  setup: { path: "/score/grid.mp3", loop: true, level: .53, cutoff: 1950 },
  circuits: { path: "/score/grid.mp3", loop: true, level: .73, cutoff: 6950 },
  briefing: { path: "/score/grid.mp3", loop: true, level: .34, cutoff: 840 },
  victory: { path: "/score/win.mp3", level: .95, wait: .68 },
  results: { path: "/score/classified.mp3", level: .65, wait: .4 },
  retirement: { path: "/score/win.mp3", level: .58, offset: 24.86, wait: 1.05 },
  cinema: { path: "/score/noon.mp3", loop: true, level: .53 },
  credits: { path: "/score/credits.mp3", level: .82 },
};
// The surface is fixed when the circuit loads. In the wet, go straight
// into the loop so even a short visit to the setup page has its own cue.
const rain = { path: "/score/rain.mp3", loop: true };
const wetTracks = {
  ...tracks,
  menu: { ...rain, level: .68, cutoff: 8000 },
  setup: { ...rain, level: .43, cutoff: 1950 },
  circuits: { ...rain, level: .59, cutoff: 6950 },
  briefing: { ...rain, level: .28, cutoff: 840 },
  cinema: { ...rain, level: .46 },
};
const synthScene = {
  opening: "menu", menu: "menu", setup: "pause", circuits: "menu", briefing: "pause",
  grid: "grid", pause: "pause", results: "results", victory: "results", retirement: "pause", cinema: "replay", credits: "drive",
};

function fade(param, t, level, seconds) {
  if (param.cancelAndHoldAtTime) param.cancelAndHoldAtTime(t);
  else {
    const current = param.value;
    param.cancelScheduledValues(t);
    param.setValueAtTime(current, t);
  }
  param.linearRampToValueAtTime(level, t + seconds);
}

export class RecordedScore {
  constructor(ctx, out, synth, { read = (path, init) => fetch(path, init), ended = null, wet = false } = {}) {
    this.ctx = ctx;
    this.out = out;
    this.synth = synth;
    this.read = read;
    this.ended = ended;
    this.serial = Promise.resolve();
    this.revision = 0;
    this.tracks = wet ? wetTracks : tracks;
    this.opened = wet;
  }

  // Preserve the take and its position while moving through the menus.
  setScene(cue, enabled = true, run = 0, replay = false) {
    const fresh = run !== this.run;
    const keepFilm = !fresh && enabled && replay && cue !== "incident";
    if (!keepFilm) this.film = null;
    if (fresh) {
      this.run = run;
      this.heard = null;
    }
    let scene = enabled && Object.hasOwn(synthScene, cue) ? cue : "drive";
    if (!fresh && scene === this.scene) return this.playing;
    const voice = this.voice, now = this.ctx.currentTime;
    // A win or retirement is a one-shot. An interrupted download or a
    // source cancelled before the scheduled downbeat has not been heard.
    if (!fresh && voice?.outcome && now > voice.at) this.heard = voice.outcome;
    if (this.heard === scene) scene = "drive";
    // Save only the position actually played. Seeking or stepping frames
    // must neither restart the arrangement nor play it in the background.
    if (keepFilm && voice?.film) {
      const buffer = voice.source.buffer;
      this.film = { buffer, offset: (voice.offset + Math.max(0, now - voice.at)) % buffer.duration };
    }
    this.scene = scene;
    const choice = scene === "menu" && !this.opened ? "opening" : scene;
    if (scene !== "drive") this.opened = true;
    this.select(choice);
    return this.playing;
  }

  retire(voice, seconds) {
    if (!voice) return;
    const t = this.ctx.currentTime;
    fade(voice.gain.gain, t, 0, seconds);
    voice.source.stop(t + seconds + .005);
  }

  select(choice, overlap = false) {
    clearTimeout(this.upcoming);
    const take = this.tracks[choice];
    // The menu, circuit list and setup share one loop. Don't restart a
    // download or decode when a driver moves between these views.
    if (take?.loop && this.pending?.path === take.path) {
      this.pending = take;
      return;
    }
    const id = ++this.revision;
    const t = this.ctx.currentTime;
    this.playing = choice !== "drive";
    this.request?.abort();
    this.request = null;
    this.pending = null;
    if (take?.loop && this.voice?.path === take.path && this.voice.film === (take === this.tracks.cinema)) {
      this.shape(this.voice, take, t, .44);
      return;
    }
    const seconds = this.playing ? .27 : .017;
    this.retire(this.tail, seconds);
    this.tail = null;
    // Keep the opening theme audible while the menu loop is decoded.
    if (this.voice?.end && take?.path === this.tracks.menu.path) this.tail = this.voice;
    else this.retire(this.voice, seconds);
    this.voice = null;
    // Grid and pause keep the original arrangements. Never fetch a track
    // while racing, while muted, or on a technical or incident replay.
    this.synth?.setScene(take ? "drive" : synthScene[choice] ?? "drive");
    if (!take) {
      if (!this.synth) this.playing = false;
      return;
    }
    if (take === this.tracks.cinema && this.film) {
      this.start(take, this.film.buffer, id, t);
      return;
    }
    this.pending = take;
    const request = this.request = new AbortController();
    // decodeAudioData has no cancellation. Serialize it so scrubbing
    // between views can't stack up a row of full-length PCM buffers.
    this.serial = this.serial.then(async () => {
      if (this.revision !== id) return;
      const timer = setTimeout(() => request.abort(), 6000);
      try {
        const response = await this.read(take.path, { signal: request.signal });
        if (!response.ok) throw Error("Score unavailable");
        const bytes = await response.arrayBuffer();
        if (this.revision !== id) return;
        // Decode loops at the exact edit rate. Resampling a finite buffer
        // before it wraps can introduce a tick at the seam on 44.1 kHz
        // devices. The output converter handles continuous playback.
        // Keep the longest decoded edit below 14 MiB at high device rates.
        const native = this.ctx.sampleRate > 48000 || take.loop && this.ctx.sampleRate !== 48000;
        if (native && !this.decoder)
          this.decoder = new OfflineAudioContext(2, 1, 48000);
        const buffer = await (native ? this.decoder : this.ctx).decodeAudioData(bytes);
        if (this.revision !== id) return;
        if (buffer.duration <= (take.offset || 0) || request.signal.aborted) throw Error("Incomplete score");
        const when = overlap && this.tail && this.pending === take ?
          Math.max(this.ctx.currentTime, this.tail.end - 1.35) : this.ctx.currentTime;
        this.start(this.pending, buffer, id, when);
        if (this.tail && when <= this.ctx.currentTime) this.retire(this.tail, .39);
      } catch {
        if (this.revision === id) {
          this.retire(this.tail, .31);
          this.synth?.setScene(synthScene[this.scene] ?? synthScene[choice]);
          if (choice === "credits") this.finish(true);
          else if (!this.synth) this.finish();
          else if (take.wait) this.heard = choice;
        }
      } finally {
        clearTimeout(timer);
        if (this.request === request) {
          this.request = null;
          this.pending = null;
        }
      }
    });
  }

  shape(voice, take, t, seconds) {
    fade(voice.gain.gain, t, take.level, seconds);
    fade(voice.tone.frequency, t, take.cutoff ?? Math.min(19000, this.ctx.sampleRate * .46), seconds);
  }

  start(take, buffer, id, when) {
    const ctx = this.ctx, source = ctx.createBufferSource();
    const gain = ctx.createGain(), tone = ctx.createBiquadFilter();
    const film = take === this.tracks.cinema, offset = film ? this.film?.offset ?? 0 : take.offset ?? 0;
    const at = when + (take.wait ?? 0);
    const voice = { path: take.path, source, gain, tone, film, offset, at,
      outcome: take.wait ? this.scene : null };
    gain.gain.value = 0;
    tone.type = "lowpass";
    tone.Q.value = -3;
    tone.frequency.value = take.cutoff ?? Math.min(19000, ctx.sampleRate * .46);
    source.buffer = buffer;
    source.loop = !!take.loop;
    source.connect(tone).connect(gain).connect(this.out);
    source.onended = () => {
      source.disconnect();
      tone.disconnect();
      gain.disconnect();
      if (voice === this.tail) this.tail = null;
      if (this.voice !== voice) return;
      this.voice = null;
      if (id !== this.revision) return;
      if (voice.outcome) this.heard = voice.outcome;
      if (take.next) this.select(take.next);
      else this.finish();
    };
    this.shape(voice, take, at, take.offset ? 1.6 : .34);
    source.start(at, offset);
    this.voice = voice;
    if (take.next) {
      // The last 1.64 seconds of the opening already fade out. Schedule
      // the entry on the audio clock so a slow frame can't leave a hole.
      voice.end = at + buffer.duration;
      this.upcoming = setTimeout(() => {
        if (this.voice === voice && this.revision === id) this.select(take.next, true);
      }, Math.max(0, buffer.duration - 4) * 1000);
    }
  }

  finish(failed = false) {
    this.playing = false;
    this.ended?.(failed);
  }
}
