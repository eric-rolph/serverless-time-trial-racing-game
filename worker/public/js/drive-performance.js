// 400 KiB per page before online racing. Keep the last 16,384 live frame intervals, enough for
// three minutes at 90 Hz or a little over a minute at 240 Hz. No per-frame
// allocation or sorting. Only copying a report touches the full window.
export const groupedDrive = mode => mode === "online" || mode === "mixed" || mode === "practice2" || mode === "practice4";

const CAPACITY = 16384, MIN_SECONDS = 60, MIN_FRAMES = 300;
const rounded = n => Math.round(n * 1000) / 1000;
const rank = (a, n, p) => rounded(a[Math.ceil(n * p / 100) - 1]);

function stats(a, count) {
  if (!count) return null;
  // The numeric TypedArray sort puts missing samples (NaN) last.
  return { p50: rank(a, count, 50), p95: rank(a, count, 95), p99: rank(a, count, 99), max: rounded(a[count - 1]) };
}

// Keep arbitrary page state, browser identifiers and driver data out of the file.
function measurements(metadata) {
  const out = {};
  if (metadata) {
    for (const k of ["width", "height", "targetFps"]) {
      if (Number.isSafeInteger(metadata[k]) && metadata[k] >= (k === "targetFps" ? 0 : 1)) out[k] = metadata[k];
    }
    if (metadata.mode === "solo" || metadata.mode === "ai" || groupedDrive(metadata.mode)) out.mode = metadata.mode;
  }
  return out;
}

// Allocate 96 KiB on the first grouped input. Retain 204.8 s of
// samples at 40 Hz. A frame can consume several groups while catching up.
// Store elapsed times only, never steering, pedals, ticks or peer data.
const GROUPS = 8192;
class ControlTimes {
  constructor() {
    this.late = new Float32Array(GROUPS);
    this.wait = new Float32Array(GROUPS);
    this.submit = new Float32Array(GROUPS);
    this.pending = new Float64Array(3 * 32); // full online input window
    this.count = this.total = 0;
  }

  add(due, sample, step) {
    if (!Number.isFinite(due) || !Number.isFinite(sample) || !Number.isFinite(step) ||
        due > sample || sample > step || this.count >= this.pending.length) return;
    this.pending[this.count++] = due;
    this.pending[this.count++] = sample;
    this.pending[this.count++] = step;
  }

  end(now) {
    for (let j = 0; j < this.count; j += 3) {
      const due = this.pending[j], sample = this.pending[j + 1], step = this.pending[j + 2];
      if (!Number.isFinite(now) || step > now) continue;
      const k = this.total++ % GROUPS;
      this.late[k] = sample - due;
      this.wait[k] = step - sample;
      this.submit[k] = now - sample;
    }
    this.count = 0;
  }

  report() {
    const groups = Math.min(this.total, GROUPS);
    const start = new Float32Array(groups);
    let over150 = 0;
    for (let i = 0; i < groups; ++i) {
      start[i] = this.late[i] + this.wait[i];
      if (this.submit[i] > 150) ++over150;
    }
    const percentiles = a => stats(a.slice(0, groups).sort(), groups);
    return { groups, totalGroups: this.total, truncated: this.total !== groups,
      sampleLateMs: percentiles(this.late), sampleToPhysicsMs: percentiles(this.wait),
      dueToPhysicsMs: stats(start.sort(), groups), sampleToSubmitMs: percentiles(this.submit), over150 };
  }
}

export class DrivePerformance {
  constructor() {
    // Preserve the precision of the callback clock at the 60 Hz boundary.
    this.frame = new Float64Array(CAPACITY);
    this.busy = new Float32Array(CAPACITY);
    this.gpu = new Float32Array(CAPACITY);
    this.scale = new Float32Array(CAPACITY);
    this.programs = new Uint32Array(CAPACITY);
    this.probe = new Uint8Array(CAPACITY);
    this.reset();
  }

  reset() {
    this.total = 0;
    this.controls = null;
    this.pending = null;
    this.lastEnd = NaN;
    this.breakCount = 0;
    this.breaks = [];
  }

  // Record a break only on resume. Opening the menu to save a finished
  // drive does not interrupt it. Keep diagnostics bounded under focus churn.
  interrupt(reason) {
    if (!this.total || (this.pending && reason !== "hidden")) return;
    this.pending = ["hidden", "unfocused", "settings", "clock"].includes(reason) ? reason : "inactive";
  }

  control(due, sample, step) {
    (this.controls ??= new ControlTimes()).add(due, sample, step);
  }

  submit(now) { this.controls?.end(now); }

  // Call only for consecutive active frames. Do not drop foreground freezes.
  // Supply each resolved GPU timer query once, never the running average.
  add(frameMs, busyMs, gpuMs, scale, programs = 0, probe = 0, end = NaN) {
    if (!(frameMs > 0) || !Number.isFinite(frameMs)) {
      this.interrupt("clock");
      return;
    }
    if (this.pending) {
      const gap = end - frameMs - this.lastEnd;
      if (this.breakCount++ < 64) this.breaks.push({ afterFrame: this.total, reason: this.pending,
        skippedMs: Number.isFinite(gap) && gap >= 0 ? rounded(gap) : null });
      this.pending = null;
    }
    this.lastEnd = end;
    const i = this.total++ % CAPACITY;
    this.frame[i] = frameMs;
    this.probe[i] = probe === 1 || probe === 2 ? probe : 0;
    this.programs[i] = Number.isSafeInteger(programs) && programs > 0 ? programs : 0;
    this.busy[i] = Number.isFinite(busyMs) && busyMs >= 0 ? busyMs : NaN;
    this.gpu[i] = Number.isFinite(gpuMs) && gpuMs > 0 ? gpuMs : NaN;
    this.scale[i] = Number.isFinite(scale) && scale > 0 && scale <= 1 ? scale : NaN;
    return this.total - 1;
  }

  // Timer results may arrive several frames later. The caller checks the
  // current drive identity. Never write through a wrapped or reused slot.
  resolveGpu(frame, ms) {
    if (!Number.isSafeInteger(frame) || frame < Math.max(0, this.total - CAPACITY) ||
        frame >= this.total || !Number.isFinite(ms) || ms <= 0) return;
    this.gpu[frame % CAPACITY] = ms;
  }

  // These are whole frames grouped by reflection work, not isolated pass
  // timings. Allocate the breakdown only when exporting a report.
  _paint(frames) {
    if (!this.probe.subarray(0, frames).some(n => n)) return null;
    const result = {};
    for (const [phase, name] of ["noFace", "face", "faceAndFilter"].entries()) {
      const frame = [], busy = [], gpu = [];
      for (let i = 0; i < frames; ++i) {
        if (this.probe[i] !== phase) continue;
        frame.push(this.frame[i]);
        if (Number.isFinite(this.busy[i])) busy.push(this.busy[i]);
        if (Number.isFinite(this.gpu[i])) gpu.push(this.gpu[i]);
      }
      const summary = values => stats(values.sort((a, b) => a - b), values.length);
      result[name] = { frames: frame.length, frameMs: summary(frame), busyMs: summary(busy),
        gpuSamples: gpu.length, gpuMs: summary(gpu) };
    }
    return result;
  }

  report(metadata) {
    const frames = Math.min(this.total, CAPACITY);
    const frame = this.frame.slice(0, frames).sort(), busy = this.busy.slice(0, frames).sort();
    const gpu = this.gpu.slice(0, frames).sort(), scales = this.scale.slice(0, frames).sort();
    let ms = 0, remainder = 0, over33 = 0, over50 = 0, busySamples = 0, gpuSamples = 0, scaleSamples = 0, belowNative = 0;
    for (let i = 0; i < frames; ++i) {
      // Compensated sum for the active duration at the 60-second boundary.
      const t = frame[i] - remainder, next = ms + t;
      remainder = (next - ms) - t;
      ms = next;
      if (frame[i] > 1000 / 30 + 0.01) ++over33;
      if (frame[i] > 50) ++over50;
      if (Number.isFinite(busy[i])) ++busySamples;
      if (Number.isFinite(gpu[i])) ++gpuSamples;
      if (Number.isFinite(scales[i])) ++scaleSamples;
      if (scales[i] < 1) ++belowNative;
    }
    // Find the worst active intervals in the retained window. Program counts
    // bracket the CPU submission, not the completion of an asynchronous query.
    const hitches = [];
    // Ordered parallel columns, firstFrame is one-based like the hitch log.
    // No absolute timestamps, hardware identifiers or control inputs.
    const series = { firstFrame: this.total - frames + 1,
      frameMs: [], busyMs: [], gpuMs: [], scale: [],
      breakCount: this.breakCount, breaks: this.breaks.map(b => ({ ...b })) };
    let elapsed = 0, before = null;
    for (let j = this.total - frames; j < this.total; j++) {
      const i = j % CAPACITY;
      series.frameMs.push(this.frame[i]);
      series.busyMs.push(Number.isFinite(this.busy[i]) ? this.busy[i] : null);
      series.gpuMs.push(Number.isFinite(this.gpu[i]) ? this.gpu[i] : null);
      series.scale.push(Number.isFinite(this.scale[i]) ? this.scale[i] : null);
      if (this.frame[i] > 50 && (hitches.length < 12 || this.frame[i] > hitches[11].frameMs)) {
        hitches.push({ frame: j + 1, atSec: rounded(elapsed / 1000), frameMs: rounded(this.frame[i]),
          busyMs: Number.isFinite(this.busy[i]) ? rounded(this.busy[i]) : null,
          programsBefore: before, programsAfter: this.programs[i] || null });
        hitches.sort((a, b) => b.frameMs - a.frameMs);
        if (hitches.length > 12) hitches.pop();
      }
      elapsed += this.frame[i];
      before = this.programs[i] || null;
    }
    const seconds = rounded(ms / 1000);
    const paintProbe = this._paint(frames);
    const context = measurements(metadata);
    const grouped = groupedDrive(context.mode);
    return {
      version: 2, ...context, series,
      ...(paintProbe ? { paintProbe } : {}),
      ...(grouped && this.controls?.total ? { controls: this.controls.report() } : {}),
      frames, totalFrames: this.total, truncated: frames !== this.total, seconds, fps: ms ? rounded(frames * 1000 / ms) : 0,
      enoughData: ms >= MIN_SECONDS * 1000 && frames >= MIN_FRAMES, minimumSeconds: MIN_SECONDS, minimumFrames: MIN_FRAMES,
      frameMs: stats(frame, frames), over33, over50, hitches,
      busySamples, busyMs: stats(busy, busySamples), gpuSamples, gpuMs: stats(gpu, gpuSamples),
      // Relative to the requested buffer. A separate manual resolution
      // choice or supersampling can change that buffer's absolute size.
      scaleSamples, scale: scaleSamples ? { min: rounded(scales[0]), p50: rank(scales, scaleSamples, 50),
        max: rounded(scales[scaleSamples - 1]), belowNative } : null,
    };
  }

  download(metadata) {
    const file = new Blob([JSON.stringify(this.report(metadata), null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(file);
    a.download = "apex-drive.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
}
