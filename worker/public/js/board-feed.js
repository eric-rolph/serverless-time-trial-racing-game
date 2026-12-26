// A packaged snapshot is for display only. Explicit live reads share a single
// request per tab. Keep the last successful board if the referee is unavailable.
export class BoardFeed {
  constructor(event, { path = globalThis.apexBoard, get = (...args) => fetch(...args), now = () => Date.now(), live } = {}) {
    Object.assign(this, { event, path, get, now, live });
    this.nextRead = 0;
    this.value = null;
    this.reading = null;
  }

  posted() {
    this.nextRead = 0;
    this.needsRefresh = true;
  }

  async read(fresh = false) {
    fresh ||= !!this.needsRefresh;
    if (this.reading) return this.reading;
    if (!fresh && this.value) return this.value;
    if (!this.needsRefresh && this.now() < this.nextRead) return this.value;
    this.needsRefresh = false;
    this.reading = this._read(fresh);
    try { return await this.reading; }
    finally { this.reading = null; }
  }

  async _read(fresh) {
    if (!fresh && !this.value && this.path) {
      try {
        const response = await this.get(this.path, { signal: AbortSignal.timeout(2000) });
        if (response.ok) {
          const board = await response.json();
          if (this.valid(board) && Number.isSafeInteger(board.generatedAtMs)) {
            return this.value = { ...board, snapshot: true };
          }
        }
      } catch { /* a missing snapshot never triggers a live read */ }
    }
    if (!fresh) return this.value = { entries: [], empty: true };
    try {
      const board = await this.live(fresh);
      if (!this.valid(board)) throw Error("Different event");
      this.nextRead = this.now() + (board.stale ? 15_000 : 60_000);
      return this.value = { ...board, snapshot: false };
    } catch {
      this.nextRead = this.now() + 15_000;
      return this.value = { ...this.value, offline: true, entries: this.value?.entries ?? [] };
    }
  }

  valid(board) {
    return board?.event === this.event && Array.isArray(board.entries) && board.entries.length <= 100 &&
      board.entries.every(row => typeof row?.name === "string" && /^[a-f0-9]{64}$/.test(row.pubkey) && Number.isFinite(row.ms) && row.ms > 0);
  }
}
