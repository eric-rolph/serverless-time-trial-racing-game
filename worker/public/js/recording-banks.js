// The manifest ships with the game. Only a trusted interaction may start warming banks.
// A load has no playback callback. An event either gets a ready slice or takes its fallback.
const MiB = 1024 * 1024;
const valid = name => /^[a-z][a-z0-9_]{0,79}$/.test(name) && !Object.hasOwn(Object.prototype, name);
const none = Promise.resolve(null);

export class RecordingBanks {
  constructor(ctx, root, manifest, options = {}) {
    if (!/^\/(?:f\/[a-f0-9]{10}\/)?[a-z][a-z0-9-]*\/$/.test(root)) throw Error("Invalid recording path");
    this.ctx = ctx;
    // Retry deadlines and shutdown still follow the playback context.
    this.decoder = options.decoder ?? ctx;
    this.root = root;
    this.get = options.get ?? ((url, init) => fetch(url, init));
    this.limit = options.limit ?? 24 * MiB;
    this.parallel = options.parallel ?? 2;
    this.timeout = options.timeout ?? 9000;
    if (!Number.isSafeInteger(this.limit) || this.limit <= 0 || !(this.timeout > 0) ||
        !Number.isInteger(this.parallel) || this.parallel < 1 || this.parallel > 4) throw Error("Invalid recording budget");
    this.pinned = new Set(options.pinned);
    this.jobs = new Map();
    this.cache = new Map();
    this.retry = new Map();
    this.cuts = new Map();
    this.manifest = manifest;
    this.bytes = this.active = this.failures = this.evictions = 0;
    this.closed = false;
    for (const [key, { bytes, frames, channels = 2, clips }] of Object.entries(manifest)) {
      if (channels !== 1 && channels !== 2) throw Error("Invalid channel count");
      if (!valid(key) || !Number.isInteger(bytes) || bytes < 1 || bytes > 5 * MiB ||
          !Number.isInteger(frames) || frames < 1 || frames > 60 * 48000) throw Error("Invalid recording size");
      for (const [id, slice] of Object.entries(clips)) {
        if (!Array.isArray(slice) || slice.length !== 2) throw Error("Invalid recording slice");
        const [start, count] = slice;
        if (!valid(id) || this.cuts.has(id) || !Number.isInteger(start) || start < 0 ||
            !Number.isInteger(count) || count <= 0 || start + count > frames) throw Error("Invalid recording slice");
        this.cuts.set(id, { key, id, offset: start / 48000, duration: count / 48000 });
      }
    }
  }

  close() {
    this.closed = true;
    this.decoder = null;
    for (const key of this.jobs.keys()) this.cancel(key);
    this.retry.clear();
    this.cache.clear();
    this.bytes = 0;
  }

  // Settle callers now, but keep the slot until the fetch or decode
  // settles. A new request for this key can queue in the meantime.
  cancel(key) {
    const job = this.jobs.get(key);
    if (!job) return;
    this.jobs.delete(key);
    job.controller?.abort();
    job.done(null);
  }

  peek(key) {
    const hit = this.cache.get(key);
    if (!hit) return null;
    this.cache.delete(key);
    this.cache.set(key, hit);
    return hit.buffer;
  }

  clip(id) {
    const cut = this.cuts.get(id);
    const buffer = cut && this.peek(cut.key);
    return buffer ? { ...cut, buffer } : null;
  }

  request(id, priority) {
    const cut = this.cuts.get(id);
    return cut ? this.warm(cut.key, priority) : none;
  }

  warm(key, priority = 0) {
    if (this.closed || this.ctx.state === "closed" || !Object.hasOwn(this.manifest, key)) return none;
    const buffer = this.peek(key);
    if (buffer) return Promise.resolve(buffer);
    const same = this.jobs.get(key);
    if (same) {
      same.priority = Math.max(priority, same.priority);
      return same.result;
    }
    if (this.retry.get(key) > this.ctx.currentTime) return none;
    if (this.jobs.size >= 16) {
      let last;
      for (const job of this.jobs.values()) {
        if (!job.controller && (!last || job.priority < last.priority)) last = job;
      }
      if (!last || last.priority >= priority) return none;
      this.cancel(last.key);
    }
    const job = { key, priority, controller: null };
    job.result = new Promise(resolve => { job.done = resolve; });
    this.jobs.set(key, job);
    this.pump();
    return job.result;
  }

  pump() {
    while (!this.closed && this.active < this.parallel) {
      let best;
      for (const job of this.jobs.values()) {
        if (!job.controller && (!best || job.priority > best.priority)) best = job;
      }
      if (!best) return;
      best.controller = new AbortController();
      this.active++;
      this.decode(best).catch(() => {
        if (this.jobs.get(best.key) === best) {
          this.failures++;
          this.retry.set(best.key, this.ctx.currentTime + 30);
        }
        return null;
      }).then(buffer => {
        this.active--;
        // A cancellation may already have settled this job and queued
        // its replacement. Only the current owner can retire the entry.
        if (this.jobs.get(best.key) === best) {
          this.jobs.delete(best.key);
          best.done(buffer);
        }
        this.pump();
      });
    }
  }

  async decode({ key, controller }) {
    const { bytes, frames, channels = 2 } = this.manifest[key];
    const timer = setTimeout(() => controller.abort(), this.timeout);
    let data;
    try {
      const res = await this.get(this.root + key + ".mp3", {
        signal: controller.signal, credentials: "omit", redirect: "error", mode: "same-origin",
      });
      if (!res.ok || res.redirected || Number(res.headers?.get("content-length")) > bytes)
        throw Error("Recording unavailable");
      data = await res.arrayBuffer();
      if (data.byteLength !== bytes) throw Error("Truncated recording");
    } finally { clearTimeout(timer); }
    if (this.closed || controller.signal.aborted) return null;
    const buffer = await this.decoder.decodeAudioData(data);
    if (this.closed || controller.signal.aborted || this.ctx.state === "closed") return null;
    if (this.decoder !== this.ctx && buffer.sampleRate !== this.decoder.sampleRate) throw Error("Unexpected recording rate");
    if (buffer.numberOfChannels !== channels || !Number.isFinite(buffer.duration) ||
        Math.abs(buffer.duration - frames / 48000) > .005) throw Error("Unexpected recording duration");
    const size = buffer.numberOfChannels * buffer.length * 4;
    let required = size;
    for (const name of this.pinned) required += this.cache.get(name)?.size ?? 0;
    if (!Number.isSafeInteger(size) || !size || required > this.limit) throw Error("Decoder budget exceeded");
    // Dropping the cache's reference does not stop a playing source.
    for (const [name, entry] of this.cache) {
      if (this.bytes + size <= this.limit) break;
      if (this.pinned.has(name)) continue;
      this.cache.delete(name);
      this.bytes -= entry.size;
      this.evictions++;
    }
    this.cache.set(key, { buffer, size });
    this.bytes += size;
    this.retry.delete(key);
    return buffer;
  }
}
