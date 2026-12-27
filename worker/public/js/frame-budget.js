// Adjust only the 3D buffer. A discrete ladder limits allocations, responds
// asymmetrically fast to heavy GPU spikes, and requires sustained headroom
// before stepping resolution back up. Supports both WebGL2 GPU timer queries
// and a VSync-safe rAF frame-time governor fallback when timer queries are absent.
const scales = [1, .92, .84, .76, .68, .6];
export const LOWEST = scales.at(-1);
const SHARP = 2; // the step below which a picture gets no smaller while the processor is what holds it up
// A missed refresh can double the interval, even when the CPU missed its
// deadline by just a millisecond. Judge work against the requested deadline.
export const cpuBusy = (budget, busyMs) => busyMs >= budget * .85;
export class FrameBudget {
  constructor(target = 60) {
    this.reset(target);
  }

  /** `scale`: what this computer needed last time, so that a restart does not begin with a stutter again. */
  reset(target = this.target, scale = 1) {
    this.target = target;
    const at = scales.findIndex((s) => s <= scale + 0.001);
    this.step = target ? Math.max(0, at < 0 ? scales.length - 1 : at) : 0;
    this.filtered = 0;
    this.rafFiltered = 0;
    this.over = this.under = this.settle = 0;
    this.processorBound = false;
    this.cpuPressureMs = this.cpuReliefMs = 0;
    this.multiple = this.lockedMs = 0;
    this.capped = false;
  }

  get scale() { return scales[this.step]; }

  // GPU queries alone miss CPU-limited frames. Watch presentation and
  // main-thread work together. Long isolated stalls do not change quality.
  // Only the effects tier is affected here, never resolution or simulation.
  observeCadence(dtMs, busyMs) {
    if (!this.target || !Number.isFinite(dtMs) || !Number.isFinite(busyMs) ||
        dtMs < 1 || dtMs > 150 || busyMs < 0) return;
    const budget = 1000 / this.target, delta = Math.min(dtMs, 50);
    const late = dtMs > budget * 1.14 && cpuBusy(budget, busyMs);
    // A miss in every four or five frames matters. Isolated slow frames
    // drain away before the next one and can add at most 50 ms each.
    this.cpuPressureMs = late ? Math.min(450, this.cpuPressureMs + delta) : Math.max(0, this.cpuPressureMs - .2 * delta);
    if (this.cpuPressureMs >= 450) this.processorBound = true;
    if (late || busyMs > budget * .72) this.cpuReliefMs = 0;
    else if (this.processorBound) {
      this.cpuReliefMs += delta;
      if (this.cpuReliefMs >= 2600) {
        this.processorBound = false;
        this.cpuReliefMs = 0;
      }
    }
  }

  // Feed asynchronous GPU times from EXT_disjoint_timer_query_webgl2.
  // Fast asymmetric downscale: drops 2 steps immediately when sustained load exceeds
  // 1.35x budget, keeps the EMA warm across transitions, and uses a shorter settle
  // window on drop (2) than on upward recovery (5).
  // The clock runs on while the card waits for a slow processor: a time that the game's own code (`busyMs`) explains is not the card's.
  sample(ms, busyMs = 0) {
    if (!this.target || !Number.isFinite(ms) || ms <= 0 || ms > 200) return;
    if (this.settle > 0) { this.settle--; return; }
    const budget = 1000 / this.target;
    const cost = Math.min(ms, budget * 2);
    this.filtered = this.filtered ? 0.75 * this.filtered + 0.25 * cost : cost;
    this.over = this.filtered > budget * 0.94 ? this.over + 1 : 0;
    this.under = this.filtered < budget * 0.65 ? this.under + 1 : 0;
    let delta = 0;
    if (this.over >= 5) {
      delta = this.filtered > budget * 1.35 ? 2 : 1;
    } else if (this.under >= 24) {
      delta = -1;
    }
    if (!delta) return;
    const prev = this.step, full = delta > 0 && busyMs > budget * 0.6 && this.filtered < busyMs * 1.7;
    if (full) this.processorBound = true;
    const next = Math.max(0, Math.min(full ? Math.max(prev, SHARP) : scales.length - 1, prev + delta));
    if (next === prev) return;
    this.step = next;
    this.settle = delta > 0 ? 2 : 5;
    // Keep EMA warm (scaled proportionally to the new resolution step) so sustained
    // load or sustained headroom doesn't waste frames cold-starting from 0.
    this.filtered *= scales[next] / scales[prev];
    this.over = this.under = 0;
  }

  // Smooth VSync-safe rAF frame-time governor fallback when WebGL2 GPU timer queries
  // are unavailable (Safari, Firefox, certain ANGLE/integrated drivers).
  // Uses >1.14x budget threshold so healthy VSync-locked displays (1.00x) stay crisp at 1.0x!
  // `busyMs`: what the game's own code takes of a frame. When that fills the frame, fewer pixels change nothing: the picture stays
  // sharp and `processorBound` asks for lighter effects instead, until sustained headroom returns.
  sampleFrame(dtMs, busyMs = 0) {
    if (!this.target || !Number.isFinite(dtMs) || dtMs <= 1 || dtMs > 150) return;
    const budget = 1000 / this.target;
    // A 30 Hz cap and an overloaded GPU can both deliver a frame every
    // other refresh. Try the whole ladder first. If the same multiple
    // persists with an idle CPU, restore native until the cadence changes.
    const interval = Math.round(dtMs / budget);
    if (!this.step && !this.lockedMs) this.multiple = interval;
    const locked = interval >= 2 && interval === this.multiple &&
      Math.abs(dtMs - interval * budget) < .04 * dtMs && busyMs < .72 * budget;
    this.lockedMs = locked ? Math.min(2600, this.lockedMs + dtMs) : Math.max(0, this.lockedMs - 3 * dtMs);
    if (this.step === scales.length - 1 && this.lockedMs >= 2600) {
      this.capped = true;
      this.step = this.rafFiltered = this.filtered = this.over = this.under = this.settle = 0;
    }
    if (this.capped && this.lockedMs >= 1800) return;
    this.capped = false;
    if (this.settle > 0) { this.settle--; return; }
    const cost = Math.min(dtMs, budget * 2.5);
    this.rafFiltered = this.rafFiltered ? 0.82 * this.rafFiltered + 0.18 * cost : cost;
    this.filtered = this.rafFiltered;
    this.over = this.rafFiltered > budget * 1.14 ? this.over + 1 : 0;
    this.under = this.rafFiltered <= budget * 1.04 ? this.under + 1 : 0;
    let delta = 0;
    if (this.rafFiltered > budget * 1.48 && this.over >= 4) {
      delta = 2;
    } else if (this.over >= 12) {
      delta = 1;
    } else if (this.under >= 150) {
      delta = -1;
    }
    if (!delta) return;
    const prev = this.step, full = delta > 0 && (this.processorBound || cpuBusy(budget, busyMs));
    if (full && prev >= SHARP) this.processorBound = true;
    const next = Math.max(0, Math.min(full ? Math.max(prev, SHARP) : scales.length - 1, prev + delta));
    if (next === prev) return;
    this.step = next;
    this.settle = delta > 0 ? (delta >= 2 ? 14 : 20) : 36;
    this.rafFiltered *= Math.sqrt(scales[next] / scales[prev]);
    this.filtered = this.rafFiltered;
    this.over = this.under = 0;
  }
}

// At 60 Hz a 48 ms deadline always lands on every third frame. With
// six reflection faces on alternate frames that misses eight phases out
// of twelve. One additional frame every six queries advances the phase.
// The full cycle is 6*n + 1 frames for any stable n, coprime to 12.
export class QueryCadence {
  constructor() { this.reset(); }
  reset() { this.next = 0; this.count = 0; }
  due(now) {
    if (now < this.next) return false;
    if (this.count === 6) {
      this.count = 0;
      return false;
    }
    this.next = now + 48;
    this.count++;
    return true;
  }
}

// Poll only completed work. Never use finish(), readPixels or a busy wait
// in the race loop. Each of the four reusable slots carries the submitting
// frame's CPU cost and, for a recorded drive, its original frame index.
export class GpuTimer {
  constructor(gl) {
    this.gl = gl;
    this.ext = gl.getExtension("EXT_disjoint_timer_query_webgl2");
    this.pending = [];
    this.free = [];
    this.active = this.completed = null;
  }

  begin() {
    if (!this.ext || this.active || this.pending.length >= 4) return;
    let slot = this.free.pop();
    if (!slot) {
      const query = this.gl.createQuery();
      if (!query) return;
      slot = { query, busyMs: 0, drive: null, frame: -1 };
    }
    slot.busyMs = 0;
    slot.drive = null;
    slot.frame = -1;
    this.active = slot;
    this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, slot.query);
  }

  end() {
    if (!this.active) return;
    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    const slot = this.active;
    this.pending.push(slot);
    this.active = null;
    return slot;
  }

  poll() {
    // Read completed before begin() can reuse the slot.
    this.completed = null;
    const {gl, pending} = this;
    if (!pending.length) return null;
    if (gl.getParameter(this.ext.GPU_DISJOINT_EXT)) {
      this.clear();
      return null;
    }
    if (!gl.getQueryParameter(pending[0].query, gl.QUERY_RESULT_AVAILABLE)) return null;
    this.completed = pending.shift();
    this.free.push(this.completed);
    return gl.getQueryParameter(this.completed.query, gl.QUERY_RESULT) / 1e6;
  }

  clear() {
    this.completed = null;
    for (const q of this.pending) this.gl.deleteQuery(q.query);
    this.pending.length = 0;
    for (const q of this.free) this.gl.deleteQuery(q.query);
    this.free.length = 0;
    if (this.active) {
      this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
      this.gl.deleteQuery(this.active.query);
      this.active = null;
    }
  }
}
