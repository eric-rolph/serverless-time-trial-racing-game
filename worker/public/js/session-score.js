// The sound of the circuit and the score have separate lifetimes. A replay
// still needs engine and track audio when the music must stay off.
export class SessionScore {
  serious = false;

  outcome = null;
  run = 0;

  reset() {
    this.serious = false;
    this.outcome = null;
    this.run++;
  }

  finish(won, retired = false) {
    this.outcome = retired ? "retirement" : won ? "victory" : "results";
  }

  classify(race) {
    this.outcome = null;
    const { result, seat, practice, world } = race ?? {};
    if (!result || race.phase === "void") return;
    if (result.reason !== "Finish" && result.reason !== "Retirement") return;
    // A rival can retire while we are still racing. A practice retirement
    // belongs to the sole human, including when the AI has already stopped.
    const left = result.reason === "Retirement";
    const retired = !!world?.out?.[seat] || left && (practice || result.winner !== seat);
    this.finish(!practice && !left && result.winner === seat, retired);
  }

  // Only a finished race from this session has a known incident history.
  // Driving data, paused inspection and manual camera work remain silent.
  cinematic(replay, tv, autoDirector) {
    return !!(this.outcome && this.outcome !== "retirement" && tv && autoDirector &&
      replay?.playing && replay.rate === 1 && !replay.incident && !replay.review);
  }

  observe(after, medical) {
    const { out, you } = after;
    // A pause can arrive before the next tick publishes out.solemn. Remember
    // injuries even with the close-up option off, after the crew leaves and
    // if replay seeks back to a time before the impact.
    if (!this.serious) this.serious = Boolean(
      out.solemn || out.red || out.end || after.hurtPeople || after.worstRival >= 3 ||
      you.rank >= 3 || (you.blows && !you.awake) ||
      medical?.kind === "unconscious" || medical?.kind === "lost" || medical?.kind === "carried"
    );
    return this.serious;
  }

  cue(scene, after, medical, wreck, countingDown, finishFilm = false, cinema = false) {
    if (this.observe(after, medical) || wreck || medical?.quiet) return "incident";
    // The final sequence of lights and every live lap are unscored. Never
    // assume a saved technical recording is safe to set to music.
    if (countingDown || scene === "drive") return "drive";
    // Free runs freeze for 900 ms between laps. The same UI also shows
    // technical stops, invalid laps and timeouts without a classification.
    if (scene === "results" || (scene === "replay" && finishFilm)) return this.outcome ?? "drive";
    if (scene === "replay") return cinema ? "cinema" : "drive";
    return scene;
  }
}
