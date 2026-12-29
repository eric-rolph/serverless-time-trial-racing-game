// The circuit changes every three days, also while the page is open. This says so in time, once for each step:
// "lastDay" (under a day left), "closing" (under three hours), "tooLate" (a lap started now would not arrive), and
// "changed" when the referee already checks another circuit or another car. Laps started after that are not ranked.
const DAY = 86_400_000, STEPS = [["lastDay", DAY], ["closing", DAY / 8], ["tooLate", 240_000]];

export class RotationWatch {
  constructor({ track, sim, event, now = () => Date.now() }) {
    Object.assign(this, { track, sim, event, _now: now, endsAt: null, changed: false });
    this._seenAt = -Infinity;
    this._ahead = 0; // the referee's clock minus this computer's
    this._heard = new Map();
    this._told = new Set();
  }

  /** Hear of one event, also when it was announced before anybody listened. Returns the way to stop. */
  on(event, hear) {
    if (!this._heard.has(event)) this._heard.set(event, new Set());
    this._heard.get(event).add(hear);
    if (this._told.has(event)) hear(this._detail());
    return () => this._heard.get(event).delete(hear);
  }

  get leftMs() { return this.endsAt === null ? null : Math.max(0, this.endsAt - this._now() - this._ahead); }

  /** Is it worth asking the referee anew before a lap? After five quiet minutes, and more often around the change. */
  get due() {
    const quiet = this._now() - this._seenAt;
    return quiet > 300_000 || quiet > 20_000 && this.leftMs !== null && this.leftMs < 240_000;
  }

  /** Feed it every answer of /api/session and /api/leaderboard. Anything else, such as an error page, is ignored. */
  see(answer) {
    const live = answer?.live ?? (answer?.token ? answer : null);
    if (live) this._seenAt = this._now();
    if (Number.isFinite(answer?.issuedAtMs)) this._ahead = answer.issuedAtMs - this._now();
    if (Number.isFinite(answer?.rotation?.nextRotationMs) && !this.changed) this.endsAt = answer.rotation.nextRotationMs;
    // The board and session both identify the layout at the top level.
    const changedEvent = this.event && /^[0-9a-f]{16}-[0-9a-f]{16}-w\d+$/.test(answer?.event) && answer.event !== this.event;
    if (/^[0-9a-f]{16}$/.test(live?.track) && (changedEvent || live.track !== this.track || (live.sim && this.sim && live.sim !== this.sim))) {
      this.over();
    }
    this.look();
  }

  /** The referee sent a lap back because it checks another circuit or another car already. */
  over() {
    this.changed = true;
    this._tell("changed");
  }

  /** Call it every minute and at the start of a lap. */
  look() {
    const left = this.leftMs;
    if (left === null || this.changed) return;
    // Only the most urgent step is news: who opens the page an hour before the end need not hear about the last day
    const due = STEPS.filter(([, ms]) => left < ms).map(([event]) => event);
    const last = due.pop();
    for (const event of due) this._told.add(event);
    if (last) this._tell(last);
  }

  _detail() { return { leftMs: this.leftMs, changed: this.changed }; }
  _tell(event) {
    if (this._told.has(event)) return;
    this._told.add(event);
    for (const hear of this._heard.get(event) ?? []) hear(this._detail());
  }
}

/** What the player reads. */
export function rotationText(event, leftMs = 0) {
  const minutes = Math.max(1, Math.round(leftMs / 60_000)), hours = Math.floor(minutes / 60);
  const left = hours >= 1 ? `${hours} h ${minutes % 60} min` : `${minutes} min`;
  switch (event) {
    case "lastDay": return `This circuit ends in ${left}.`;
    case "closing": return `Last chance on this circuit: it ends in ${left}.`;
    case "tooLate": return "This circuit ends in a few minutes. A lap started now may arrive too late to count.";
    case "changed": return "A new circuit is live. You can go on driving here, but laps no longer count. Reload the page for the new circuit.";
    default: return "";
  }
}
