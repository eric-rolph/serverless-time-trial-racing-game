#!/usr/bin/env node
// Offline only. Run `node tools/drive-report.mjs [--check] apex-drive.json [...]`.
// --check requires sustained 1080p60 pacing. --native additionally requires
// full internal scale for every measured frame. Neither identifies the PC.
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

// These are proposed release targets, not a hardware score or a trust check.
export function assessDrive(r, native = false) {
  if (r?.version !== 1 || !integer(r.frames) || !r.frames || !times(r.frameMs) ||
      !Number.isFinite(r.seconds) || !(r.seconds > 0) || !Number.isFinite(r.fps) ||
      Math.abs(r.fps - r.frames / r.seconds) > .01 + r.fps * .001 / r.seconds ||
      !integer(r.over50) || r.over50 > r.frames || !integer(r.scaleSamples) || r.scaleSamples > r.frames ||
      (r.scaleSamples && (!integer(r.scale?.belowNative) || r.scale.belowNative > r.scaleSamples ||
        !(r.scale.min > 0 && r.scale.min <= r.scale.p50 && r.scale.p50 <= r.scale.max && r.scale.max <= 1))))
    throw Error("Expected a nonempty Apex drive report, version 1.");
  const missing = [], misses = [];
  if (r.width !== 1920 || r.height !== 1080) missing.push("1920 × 1080 drawing buffer");
  if (r.targetFps !== 60) missing.push("60 fps target");
  if (!["solo", "ai", "online", "mixed", "practice2", "practice4"].includes(r.mode)) missing.push("drive mode");
  if (r.seconds < 60 || r.frames < 300) missing.push("60 active seconds and 300 frames");
  if (r.scaleSamples !== r.frames) missing.push("scale on each frame");
  if (r.fps < 59) misses.push("at least 59 fps average");
  if (r.frameMs.p95 > 20) misses.push("p95 at most 20 ms");
  if (r.frameMs.p99 > 33.34) misses.push("p99 at most 33.34 ms");
  if (r.over50) misses.push("no frames over 50 ms");
  if (native && r.scale?.belowNative) misses.push("full internal resolution");
  const fullScale = r.scaleSamples === r.frames && !r.scale.belowNative;
  return { status: missing.length ? "incomplete" : misses.length ? "miss" : "pass", missing, misses, fullScale };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { values, positionals } = parseArgs({ allowPositionals: true,
    options: { check: { type: "boolean" }, native: { type: "boolean" } } });
  if (!positionals.length) {
    console.error("Usage: node tools/drive-report.mjs [--check] [--native] apex-drive.json [...]");
    process.exitCode = 2;
  }
  for (const [i, path] of positionals.entries()) {
    try {
      const r = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
      const result = assessDrive(r, values.native);
      console.log(JSON.stringify({ run: i + 1, ...result, mode: r.mode, seconds: r.seconds, frames: r.frames,
        truncated: r.truncated, fps: r.fps, frameMs: r.frameMs, over50: r.over50,
        busyMs: r.busyMs, gpuMs: r.gpuMs, gpuSamples: r.gpuSamples, scale: r.scale, controls: controlSummary(r.controls) }));
      if ((values.check || values.native) && result.status !== "pass") process.exitCode ||= 1;
    } catch {
      console.error("Run", i + 1, "could not be read as a nonempty Apex drive report, version 1.");
      process.exitCode = 2;
    }
  }
}
