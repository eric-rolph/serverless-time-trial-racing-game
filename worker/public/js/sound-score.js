import { Music } from "./music.js";
import { RecordedScore } from "./recorded-score.js";

// Use the recording as soon as the output exists. Only grid, pause and
// missing recordings need the synthesizer. A late load must honour silence.
export function makeScore(ctx, out, options, make = () => new Music(ctx, out)) {
  let revision = 0, clock, pending, synth;
  const score = new RecordedScore(ctx, out, {
    async setScene(name) {
      const id = ++revision;
      clearTimeout(clock);
      if (name === "drive") {
        synth?.setScene("drive");
        return;
      }
      if (!synth) {
        pending ??= (async () => {
          const candidate = make();
          return await candidate.load() ? candidate : null;
        })().catch(() => null);
        const loaded = await pending;
        if (id !== revision) return;
        pending = null;
        if (!loaded) return score.finish(true);
        synth = loaded;
      }
      synth.setScene(name);
      if (!score.tracks[score.scene]?.wait) return;
      // The synth has looping arrangements. Limit an outcome to one short
      // phrase, measured in played seconds even if the tab is suspended.
      const end = ctx.currentTime + 9;
      function fadeOut() {
        if (id !== revision) return;
        const left = end - ctx.currentTime;
        if (left > .01) clock = setTimeout(fadeOut, Math.max(100, left * 1000));
        else {
          synth.setScene("drive");
          score.finish();
        }
      }
      fadeOut();
    },
  }, options);
  return score;
}
