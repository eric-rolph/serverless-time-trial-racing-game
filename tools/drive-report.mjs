#!/usr/bin/env node
// Offline only. Run `node tools/drive-report.mjs [--check] apex-drive.json [...]`.
// --check requires sustained 1080p60 pacing including 50 fps 1% lows.
// --native additionally requires full scale. Neither authenticates the PC.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const integer = n => Number.isSafeInteger(n) && n >= 0;
const times = t => t && [t.p50, t.p95, t.p99, t.max].every(x => Number.isFinite(x) && x >= 0) &&
  t.p50 <= t.p95 && t.p95 <= t.p99 && t.p99 <= t.max;

// Read only the measured timing fields. Never echo arbitrary metadata from
// somebody else's file into the comparison.
export function controlSummary(c) {
  if (c == null) return undefined;
  const keys = ["sampleLateMs", "sampleToPhysicsMs", "dueToPhysicsMs", "sampleToSubmitMs"];
  if (!integer(c.groups) || !c.groups || c.groups > 8192 || !integer(c.totalGroups) ||
      c.totalGroups < c.groups || c.truncated !== (c.groups < c.totalGroups) ||
      !integer(c.over150) || c.over150 > c.groups || !keys.every(k => times(c[k])))
    throw Error("Invalid control statistics.");
  const out = { groups: c.groups, totalGroups: c.totalGroups, over150: c.over150 };
  for (const key of keys) {
    const { p50, p95, p99, max } = c[key];
    out[key] = { p50, p95, p99, max };
  }
  return out;
}

const environments = ["unverified", "development", "windows-vm", "linux-vm", "target-candidate"];
const modes = ["solo", "ai", "online", "mixed", "practice2", "practice4"];
export function testEnvironment(label = "unverified") {
  if (!environments.includes(label)) throw Error("Unknown test environment.");
  return label;
}
const rounded = n => Math.round(n * 1000) / 1000;
const percentile = (values, p) => values[Math.ceil(values.length * p / 100) - 1];
const valid = test => { if (!test) throw Error("Invalid Apex frame series."); };

// Use one sum of times, never a mean of rates. Compensate for accumulated
// clock fractions so an exact 60 Hz fixture stays on the boundary.
function sum(times, start = 0) {
  let total = 0, remainder = 0;
  for (let i = start; i < times.length; ++i) {
    const t = times[i] - remainder, next = total + t;
    remainder = (next - total) - t;
    total = next;
  }
  return total;
}

function checkRanks(sorted, summary) {
  if (!sorted.length) return valid(summary === null);
  valid(times(summary) && [50, 95, 99].every(p => rounded(percentile(sorted, p)) === summary["p" + p]) &&
    rounded(sorted.at(-1)) === summary.max);
}

// The portable CLI is self-contained. Recompute the gate independently
// of the browser's rounded summaries. A wrapped window has no startup.
function auditSeries(r) {
  const s = r.series, n = r.frames;
  valid(n <= 16384 && integer(r.totalFrames) && r.totalFrames >= n && r.truncated === (n < r.totalFrames) &&
    s?.firstFrame === r.totalFrames - n + 1);
  valid(integer(s.breakCount) && s.breakCount < r.totalFrames &&
    Array.isArray(s.breaks) && s.breaks.length === Math.min(s.breakCount, 64));
  let after = 0;
  for (const b of s.breaks) {
    valid(integer(b?.afterFrame) && b.afterFrame > after && b.afterFrame < r.totalFrames &&
      ["hidden", "unfocused", "inactive", "settings", "clock"].includes(b.reason) &&
      (b.skippedMs === null || (Number.isFinite(b.skippedMs) && b.skippedMs >= 0)));
    after = b.afterFrame;
  }
  function column(key, count, accept) {
    const values = s[key];
    valid(Array.isArray(values) && values.length === n);
    const sorted = values.filter(v => v !== null).sort((a, b) => a - b);
    valid(sorted.length === count && sorted.every(v => Number.isFinite(v) && accept(v)));
    return sorted;
  }
  const frame = column("frameMs", n, x => x > 0);
  checkRanks(frame, r.frameMs);
  checkRanks(column("busyMs", r.busySamples, x => x >= 0), r.busyMs);
  checkRanks(column("gpuMs", r.gpuSamples, x => x > 0), r.gpuMs);
  const scale = column("scale", r.scaleSamples, x => x > 0 && x <= 1);
  if (scale.length) valid(r.scale.min === rounded(scale[0]) && r.scale.max === rounded(scale.at(-1)) &&
    r.scale.p50 === rounded(percentile(scale, 50)) && r.scale.belowNative === scale.filter(x => x < 1).length);
  else valid(r.scale === null);
  // Match the exporter's rounding exactly, then gate on unrounded values.
  const ms = sum(frame);
  valid(rounded(ms / 1000) === r.seconds && rounded(1000 * n / ms) === r.fps &&
    r.over50 === frame.filter(t => t > 50).length && r.over33 === frame.filter(t => t > 1000 / 30 + .01).length);
  const slowest1Frames = Math.ceil(n / 100), slowest01Frames = Math.ceil(n / 1000);
  let startup = null;
  if (!r.truncated) {
    // Include each frame starting in the first five active seconds, even
    // when its stall crosses the boundary. All also count in the full run.
    let elapsed = 0, frames = 0, over50 = 0, worstMs = 0;
    while (frames < n && elapsed < 5000) {
      const t = s.frameMs[frames++];
      elapsed += t;
      if (t > 50) over50++;
      worstMs = Math.max(worstMs, t);
    }
    startup = { frames, elapsedMs: elapsed, over50, worstMs };
  }
  return {
    meanFps: 1000 * n / ms, meanMs: ms / n, activeMs: ms,
    low1Fps: 1000 * slowest1Frames / sum(frame, n - slowest1Frames), slowest1Frames,
    low01Fps: 1000 * slowest01Frames / sum(frame, n - slowest01Frames), slowest01Frames,
    p95Ms: percentile(frame, 95), p99Ms: percentile(frame, 99), worstMs: frame.at(-1),
    startup, interruptions: s.breakCount,
  };
}

// Pass/fail is per capture. No self-declared environment can certify a machine.
export function assessDrive(r, native = false, label) {
  const recorded = testEnvironment(r?.profile?.environment);
  const environment = testEnvironment(label ?? recorded);
  if (recorded !== "unverified" && environment !== recorded) throw Error("Conflicting test environments.");
  if (![1, 2].includes(r?.version) || !integer(r.frames) || !r.frames || !times(r.frameMs) ||
      !Number.isFinite(r.seconds) || !(r.seconds > 0) || !Number.isFinite(r.fps) ||
      Math.abs(r.fps - r.frames / r.seconds) > .01 + r.fps * .001 / r.seconds ||
      !integer(r.over50) || r.over50 > r.frames || !integer(r.scaleSamples) || r.scaleSamples > r.frames ||
      (r.scaleSamples && (!integer(r.scale?.belowNative) || r.scale.belowNative > r.scaleSamples ||
        !(r.scale.min > 0 && r.scale.min <= r.scale.p50 && r.scale.p50 <= r.scale.max && r.scale.max <= 1))))
    throw Error("Expected a nonempty Apex drive report, version 1 or 2.");
  const pacing = r.version === 2 ? auditSeries(r) : null;
  const missing = [], misses = [];
  if (r.profile?.diagnostic) missing.push("uninstrumented run");
  if (r.profile?.valid === false) missing.push("valid reference drive");
  if (r.width !== 1920 || r.height !== 1080) missing.push("1920 × 1080 drawing buffer");
  if (r.targetFps !== 60) missing.push("60 fps target");
  if (!modes.includes(r.mode)) missing.push("drive mode");
  if (!pacing) missing.push("version 2 foreground frame series");
  if (r.truncated) missing.push("complete run before the frame window wrapped");
  if (pacing?.interruptions) missing.push("continuous foreground run");
  if ((pacing ? pacing.activeMs < 60000 : r.seconds < 60) || r.frames < 300) missing.push("60 active seconds and 300 frames");
  if (r.scaleSamples !== r.frames) missing.push("scale on each frame");
  if ((pacing?.meanFps ?? r.fps) < 60 - 60 * Number.EPSILON) misses.push("at least 60 fps average");
  if (pacing && pacing.low1Fps < 50) misses.push("1% low at least 50 fps");
  if ((pacing?.p95Ms ?? r.frameMs.p95) > 20) misses.push("p95 at most 20 ms");
  if ((pacing?.p99Ms ?? r.frameMs.p99) > 33.34) misses.push("p99 at most 33.34 ms");
  if (r.over50) misses.push("no frames over 50 ms");
  if (native && r.scale?.belowNative) misses.push("full internal resolution");
  const fullScale = r.scaleSamples === r.frames && !r.scale.belowNative;
  const resolution = r.scaleSamples !== r.frames ? "unknown" : fullScale ? "native" : "adaptive";
  return { status: missing.length ? "incomplete" : misses.length ? "miss" : "pass", missing, misses, fullScale,
    resolution, pacing, environment, scope: "callback cadence", proxy: environment !== "target-candidate", targetVerified: false };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { values, positionals } = parseArgs({ allowPositionals: true,
    options: { check: { type: "boolean" }, native: { type: "boolean" }, environment: { type: "string" } } });
  if (!positionals.length || (values.environment && !environments.includes(values.environment))) {
    console.error("Usage: node tools/drive-report.mjs [--check] [--native] [--environment " + environments.join("|") + "] apex-drive.json [...]");
    process.exitCode = 2;
  }
  for (const [i, path] of positionals.entries()) {
    try {
      const r = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
      const result = assessDrive(r, values.native, values.environment);
      const stats = t => times(t) ? { p50: t.p50, p95: t.p95, p99: t.p99, max: t.max } : null;
      const startup = r.profile && r.profile.readyMs > 0 && Number.isFinite(r.profile.readyMs) &&
        r.profile.firstTickMs >= r.profile.readyMs && Number.isFinite(r.profile.firstTickMs)
        ? { readyMs: r.profile.readyMs, firstTickMs: r.profile.firstTickMs } : null;
      console.log(JSON.stringify({ run: i + 1, ...result, mode: modes.includes(r.mode) ? r.mode : null,
        width: integer(r.width) ? r.width : null, height: integer(r.height) ? r.height : null,
        seconds: r.seconds, frames: r.frames, truncated: !!r.truncated, fps: r.fps, frameMs: stats(r.frameMs), over50: r.over50,
        busyMs: stats(r.busyMs), gpuMs: stats(r.gpuMs), gpuSamples: integer(r.gpuSamples) ? r.gpuSamples : null,
        scale: r.scaleSamples ? { min: +r.scale.min, p50: +r.scale.p50, max: +r.scale.max, belowNative: r.scale.belowNative } : null,
        navigation: startup, controls: controlSummary(r.controls) }));
      if ((values.check || values.native) && result.status !== "pass") process.exitCode ||= 1;
    } catch {
      console.error("Run", i + 1, "has missing or inconsistent Apex measurements. Expected report version 1 or 2.");
      process.exitCode = 2;
    }
  }
}
