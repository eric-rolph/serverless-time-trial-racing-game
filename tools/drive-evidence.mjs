// Optional, loopback-only instrumentation for tools/solo-profile.mjs.
// This module is never loaded by the shipped client. The two methods sent
// into the browser must not reference module scope.
export function readClientEvidence() {
  const renderer = window.__sttr.postFx.renderer;
  const gl = renderer.getContext();
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const rows = [];
  for (const type of ["navigation", "resource"]) {
    for (const e of performance.getEntriesByType(type)) {
      const url = new URL(e.name, location.href);
      if (url.origin !== location.origin || url.protocol !== location.protocol) continue;
      rows.push({ path: url.pathname, kind: e.initiatorType, startMs: e.startTime,
        responseMs: e.responseStart, endMs: e.responseEnd, status: e.responseStatus ?? null,
        transferBytes: e.transferSize, encodedBytes: e.encodedBodySize, decodedBytes: e.decodedBodySize });
    }
  }
  return {
    loading: { rows, overflow: !!window.apexResourceOverflow },
    display: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio, focusedAtEnd: document.hasFocus(),
      drawingWidth: gl.drawingBufferWidth, drawingHeight: gl.drawingBufferHeight,
      sceneWidthAtEnd: window.__sttr.postFx._sceneRT?.width ?? null,
      sceneHeightAtEnd: window.__sttr.postFx._sceneRT?.height ?? null,
      renderer: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : null },
    finish: { jsHeapBytes: performance.memory?.usedJSHeapSize ?? null,
      textures: renderer.info.memory.textures, geometries: renderer.info.memory.geometries,
      programs: renderer.info.programs?.length ?? null },
  };
}

// The frame budget chooses a two-decimal scale step. PostProcessPipeline
// floors the scaled dimensions. Recover the step from its Float32 copy.
export function viewportSteps(report) {
  const counts = new Map();
  for (const value of report.series?.scale ?? []) {
    if (!Number.isFinite(value)) continue;
    const scale = Math.round(value * 100) / 100;
    counts.set(scale, (counts.get(scale) ?? 0) + 1);
  }
  return Array.from(counts, ([scale, frames]) => ({ scale, frames,
    width: Math.max(1, Math.floor(report.width * scale)), height: Math.max(1, Math.floor(report.height * scale)) }));
}

// Count completed same-origin HTTP responses at each client milestone.
// No asset or clock is inferred for a request not in the document timeline.
export function summarizeLoading({ rows, overflow }, requested, times) {
  const synthetic = path => path.startsWith("/house/");
  // In Chrome 159 a finished worker fetch can have responseEnd before
  // startTime. Keep its body, flag the clock and don't assign a milestone
  // until every reported timestamp for that response is on the same side.
  const completed = rows.filter(r => !synthetic(r.path) && Number.isFinite(r.endMs) && r.endMs > 0 &&
    Number.isFinite(r.startMs) && Number.isFinite(r.responseMs ?? 0));
  const latest = r => Math.max(r.startMs, r.responseMs ?? 0, r.endMs);
  const invertedClocks = completed.filter(r => latest(r) > r.endMs).map(r => r.path);
  const pending = requested.filter(path => !synthetic(path));
  const extra = [];
  for (const row of completed) {
    const i = pending.indexOf(row.path);
    if (i < 0) extra.push(row.path);
    else pending.splice(i, 1);
  }
  function by(ms) {
    const out = { responses: 0, encodedBytes: 0, decodedBytes: 0, transferBytes: 0, zeroTransfer: 0, uncertainEncodedBytes: 0 };
    for (const r of completed) if (r.endMs <= ms) {
      if (latest(r) > ms) {
        out.uncertainEncodedBytes += r.encodedBytes;
        continue;
      }
      out.responses++;
      out.encodedBytes += r.encodedBytes;
      out.decodedBytes += r.decodedBytes;
      out.transferBytes += r.transferBytes;
      if (!r.transferBytes) out.zeroTransfer++;
    }
    return out;
  }
  const all = by(Infinity), { readyMs, driveClickMs, firstTickMs } = times;
  const valid = [readyMs, driveClickMs, firstTickMs].every(t => Number.isFinite(t) && t > 0) &&
    firstTickMs >= driveClickMs && driveClickMs >= readyMs;
  const bytesComplete = !overflow && all.responses > 0 && !pending.length && !extra.length && !all.zeroTransfer;
  return {
    complete: valid && bytesComplete && !invertedClocks.length, bytesComplete, invertedClocks,
    ready: readyMs > 0 ? by(readyMs) : null, firstTick: valid ? by(firstTickMs) : null,
    clickToFirstTickMs: valid ? firstTickMs - driveClickMs : null,
    all, overflow, unmatched: pending, extra, syntheticReplies: rows.filter(r => synthetic(r.path)).length,
  };
}

// The game invokes its tick loop and presentation synchronously in one
// callback. Flush only after that call stack unwinds. A diagnostic observer
// therefore never steps the sim, requests a draw or reads GPU pixels.
export function installDriveBudgets({ ticks, capacity = 16384 }, host = window) {
  const app = host.__sttr;
  const measured = [], restore = [], unavailable = [];
  const tick = new Int32Array(capacity);
  let active = false, pending = false, index = 0, lastInput = -1;

  function flush() {
    if (!pending) return;
    pending = false;
    if (index < capacity) tick[index] = lastInput;
    for (const channel of measured) {
      if (index < capacity) {
        channel.ms[index] = channel.time;
        channel.calls[index] = channel.count;
      }
      channel.time = channel.count = 0;
    }
    index++;
    if (lastInput >= ticks - 1) active = false;
  }

  function begin() {
    if (!pending) {
      pending = true;
      host.queueMicrotask(flush);
    }
  }

  for (const [name, target, method] of [
    ["physicsStep", app.sim, "step"], ["audioUpdate", app.engineer?.audio, "update"],
    ["crowdUpdate", app.crowdLife, "update"], ["campUpdate", app.campLife, "update"],
    ["sceneSubmit", app.postFx, "render"],
  ]) {
    const original = target?.[method];
    if (typeof original !== "function" || Object.isFrozen(target)) {
      unavailable.push(name);
      continue;
    }
    const own = Object.getOwnPropertyDescriptor(target, method);
    const channel = { name, calls: new Uint32Array(capacity), ms: new Float64Array(capacity), count: 0, time: 0 };
    function wrapped() {
      if (!active) return original.apply(this, arguments);
      begin();
      const start = host.performance.now();
      try { return original.apply(this, arguments); }
      finally {
        channel.time += host.performance.now() - start;
        channel.count++;
      }
    }
    try {
      Object.defineProperty(target, method, { value: wrapped, writable: true, configurable: true });
    } catch {
      unavailable.push(name);
      continue;
    }
    measured.push(channel);
    restore.push(() => {
      if (target[method] !== wrapped) return;
      if (own) Object.defineProperty(target, method, own);
      else delete target[method];
    });
  }

  host.apexDriveBudgets = {
    input(n) { active = true; lastInput = n; begin(); },
    finish() {
      flush();
      active = false;
      for (const undo of restore) undo();
      const channels = {};
      for (const c of measured) {
        channels[c.name] = { ms: Array.from(c.ms.subarray(0, index)), calls: Array.from(c.calls.subarray(0, index)) };
      }
      return { ticks, unavailable, channels, lastInputTick: Array.from(tick.subarray(0, index)), dropped: Math.max(0, index - capacity) };
    },
  };
}

export function summarizeBudgets(raw) {
  const channels = {};
  const rows = raw.lastInputTick.length;
  for (const [name, data] of Object.entries(raw.channels)) {
    const sorted = [...data.ms].sort((a, b) => a - b);
    const rank = p => sorted[Math.ceil(rows * p / 100) - 1] ?? null;
    channels[name] = {
      calls: data.calls.reduce((n, x) => n + x, 0), framesWithCalls: data.calls.filter(Boolean).length,
      meanMs: rows ? sorted.reduce((n, x) => n + x, 0) / rows : null,
      p50Ms: rank(50), p95Ms: rank(95), p99Ms: rank(99), maxMs: sorted.at(-1) ?? null,
    };
  }
  const ticksComplete = !raw.dropped && raw.lastInputTick.at(-1) === raw.ticks - 1 && channels.physicsStep?.calls === raw.ticks;
  const complete = ticksComplete && !raw.unavailable.length && Object.values(channels).every(c => c.calls > 0);
  return { complete, ticksComplete, rows, dropped: raw.dropped, unavailable: raw.unavailable, channels };
}
