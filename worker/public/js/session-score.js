// The sound of the circuit and the score have separate lifetimes. A replay
// still needs engine and track audio when the music must stay off.
export class SessionScore {
  serious = false;

  reset() { this.serious = false; }

  cue(scene, after, medical, wreck, countdown, finishFilm = false) {
    const { out, you } = after;
    // A pause can arrive before the next tick publishes out.solemn. Remember
    // injuries even with the close-up option off, after the crew leaves and
    // if replay seeks back to a time before the impact.
    if (!this.serious) this.serious = Boolean(
      out.solemn || out.red || out.end || after.hurtPeople || after.worstRival >= 3 ||
      you.rank >= 3 || (you.blows && !you.awake) ||
      medical?.kind === "unconscious" || medical?.kind === "lost" || medical?.kind === "carried"
    );
    if (this.serious || wreck || medical?.quiet) return "incident";
    // The final sequence of lights and every live lap are unscored. Never
    // assume a saved technical recording is safe to set to music.
    if (countdown > 0 || scene === "drive") return "drive";
    if (scene === "replay") return finishFilm ? "results" : "drive";
    return scene;
  }
}
