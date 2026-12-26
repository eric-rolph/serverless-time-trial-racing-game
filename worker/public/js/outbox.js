// Finished laps on their way to the referee. A lap is written here, signed, before anything is sent, and leaves only
// with a final answer: a lost connection, a closed tab or a referee that is down costs time, never the lap.
import { packLog, transact, unpackLog } from "./lap-store.js";
import { postLap, signLap, trackOfLog } from "./lap.js";

const WAITS_S = [2, 5, 15, 60, 300]; // then park it until the next ranked visit
const NOT_FINAL = new Set(["rate_limited", "internal"]);

const isFinal = (answer) => answer.status !== "checking" && !(answer.status === "rejected" && NOT_FINAL.has(answer.reason));

/**
 * Events, for messages to the player: "stage" {lap, stage}, "waiting" {lap, seconds, online} after a failed try,
 * "result" {lap, result}, and "over" {lap} when a lap from an earlier visit belongs to a circuit that has ended.
 */
export class Outbox {
  constructor({ post = postLap, sign = signLap, wait = (ms, run) => setTimeout(run, ms), cancel = clearTimeout, events = globalThis } = {}) {
    Object.assign(this, { _post: post, _sign: sign, _wait: wait, _cancel: cancel });
    this._laps = new Map(); // id -> lap; the store is only the copy that survives the page
    this._heard = new Map();
    events.addEventListener?.("online", () => this.hurry());
  }

  on(event, hear) {
    if (!this._heard.has(event)) this._heard.set(event, new Set());
    this._heard.get(event).add(hear);
    return () => this._heard.get(event).delete(hear);
  }
  _tell(event, detail) { for (const hear of this._heard.get(event) ?? []) hear(detail); }

  get waiting() { return this._laps.size; }

  /** Resolves with the final answer or a deferred result after bounded retries. `unranked` is whyUnranked(): such a lap never goes out. */
  async send({ log, name = "", proof = null, claimMode = "immediate", unranked = null, facts = {} }) {
    if (unranked) throw new Error(unranked);
    const header = await this._sign(log, name, proof, { claimMode });
    const lap = { id: `${trackOfLog(log)}-${header.sig.slice(0, 22)}`, track: trackOfLog(log), header, log, tries: 0, finishedAt: Date.now(), facts };
    const done = new Promise((resolve) => { lap.resolve = resolve; });
    this._laps.set(lap.id, lap);
    lap.kept = await this._keep(lap);
    void this._try(lap);
    return done;
  }

  /** Laps from earlier visits. Those of a circuit that has ended would only be refused, so they are taken out. */
  async resume(track, eventKey = null) {
    let rows = [];
    try {
      rows = await transact(["outbox"], "readonly", (t, answer) => {
        t.objectStore("outbox").getAll().onsuccess = (e) => answer(e.target.result);
      });
    } catch { return 0; }
    let found = 0;
    for (const { pack, ...row } of rows) {
      if (this._laps.has(row.id)) continue;
      if (row.track !== track || (eventKey && row.facts?.eventKey !== eventKey)) {
        await this._forget(row);
        this._tell("over", { lap: row });
        continue;
      }
      try {
        const lap = { ...row, log: await unpackLog(pack), tries: 0, kept: true, earlier: true };
        this._laps.set(lap.id, lap);
        void this._try(lap);
        found++;
      } catch { await this._forget(row); }
    }
    return found;
  }

  /** Try everything now, as when the network comes back. */
  hurry() {
    for (const lap of this._laps.values()) {
      if (!lap.timer) continue;
      this._cancel(lap.timer);
      lap.timer = null;
      void this._try(lap);
    }
  }

  async _keep({ id, track, header, log, finishedAt, facts }) {
    try {
      const pack = await packLog(log);
      await transact(["outbox"], "readwrite", (t) => { t.objectStore("outbox").put({ id, track, header, pack, finishedAt, facts }, id); });
      return true;
    } catch { return false; } // no database: it is still sent as long as the page is open
  }
  async _forget({ id }) {
    try { await transact(["outbox"], "readwrite", (t) => { t.objectStore("outbox").delete(id); }); } catch { /* nothing kept */ }
  }

  async _try(lap) {
    let answer = null, error = null;
    try { answer = await this._post(lap.header, lap.log, (stage) => this._tell("stage", { lap, stage })); }
    catch (e) { error = e; }
    if (answer && isFinal(answer)) {
      this._laps.delete(lap.id);
      await this._forget(lap);
      this._tell("result", { lap, result: answer });
      lap.resolve?.(answer);
      return;
    }
    const checking = answer?.status === "checking";
    if ((lap.attempts = (lap.attempts ?? 0) + 1) > WAITS_S.length) {
      this._laps.delete(lap.id);
      lap.resolve?.({ status: "deferred", kept: lap.kept });
      return; // retain the original signed packet in IndexedDB
    }
    const seconds = checking ? Math.max(1, (answer.retryAfterMs ?? 3000) / 1000) : WAITS_S[lap.tries++];
    lap.timer = this._wait(seconds * 1000, () => { lap.timer = null; void this._try(lap); });
    this._tell("waiting", { lap, seconds, checking, online: globalThis.navigator?.onLine !== false, error });
  }
}

export const outbox = new Outbox();
