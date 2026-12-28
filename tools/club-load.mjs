#!/usr/bin/env node
// F.1b. Analyze a saved fresh loopback Club capture without starting a browser.
// node tools/club-load.mjs --check runs/club-01.json
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { summarizeLoading } from "./drive-evidence.mjs";

// The 673b87b control used 28,903,823 encoded body bytes to first tick.
// These provisional ceilings apply to uncompressed local dist responses only.
export const CLUB_FIRST_TICK = Object.freeze({ totalBytes: 29_000_000, fieldBytes: 250_000 });

export function assessClubLoad(report, side) {
  const { profile } = report;
  const { loading, requested, timings, expected, actual, checks } = side;
  const missing = [], misses = [];
  if (report.version !== 2 || report.mode !== "solo" || report.width !== 1920 || report.height !== 1080 ||
      profile?.source !== "dist" || profile.layout !== "club" || profile.setup !== "stock" ||
      profile.quality !== "auto" || profile.camera !== "chase" || profile.diagnostic !== false ||
      profile.shaderDiskCacheDisabled !== false || side.cache !== "fresh loopback context, no-store, service workers blocked")
    missing.push("fresh stock Club dist capture with the default chase camera");
  if (profile?.valid !== true || !side.identity?.cleanTrackedFiles ||
      !["client", "textures", "race", "driving", "ticks", "physics"].every(k => checks?.[k] === true) ||
      !Number.isSafeInteger(actual?.ticks) || actual.ticks <= 0 || actual.ticks !== actual.lapTicks ||
      actual.ticks !== expected?.ticks || actual.ticks !== profile?.ticks ||
      !actual.state || actual.state !== expected?.state || actual.state !== profile?.finalHash ||
      profile.readyMs !== timings?.readyMs || profile.firstTickMs !== timings?.firstTickMs ||
      profile.environment !== side.environment)
    missing.push("valid capture and matching evidence companion");
  if (!Array.isArray(loading?.rows) || !Array.isArray(requested) || !timings ||
      !loading.rows.every(r => typeof r?.path === "string" && ["encodedBytes", "decodedBytes", "transferBytes"]
        .every(k => Number.isSafeInteger(r[k]) && r[k] >= 0))) throw Error("Invalid resource rows");
  const sum = summarizeLoading(loading, requested, timings);
  const byFirstTick = r => Math.max(r.startMs, r.responseMs, r.endMs) <= timings.firstTickMs;
  if (!sum.bytesComplete || !sum.firstTick || sum.firstTick.uncertainEncodedBytes ||
      loading.overflow !== false || !loading.rows.some(r => r.path === "/" && byFirstTick(r)) ||
      !loading.rows.some(r => /^\/b\/app-[^/]+\.js$/.test(r.path) && byFirstTick(r)))
    missing.push("complete first-tick byte accounting");
  let fieldBytes = 0, fieldResponses = 0;
  for (const row of loading.rows) {
    if (row.path.startsWith("/house/")) continue;
    if (row.status !== 200 || !(row.encodedBytes > 0) || row.encodedBytes !== row.decodedBytes ||
        row.transferBytes < row.encodedBytes ||
        ![row.startMs, row.responseMs, row.endMs].every(t => Number.isFinite(t) && t >= 0) || !row.endMs) {
      if (!missing.includes("uncompressed successful responses")) missing.push("uncompressed successful responses");
      continue;
    }
    if (byFirstTick(row) && /(^|\/)field\//.test(row.path)) {
      fieldResponses++;
      fieldBytes += row.encodedBytes;
    }
  }
  const totalBytes = sum.firstTick?.encodedBytes ?? null;
  if (totalBytes > CLUB_FIRST_TICK.totalBytes) misses.push("total encoded bytes");
  if (fieldBytes > CLUB_FIRST_TICK.fieldBytes) misses.push("field bank bytes");
  return {
    version: 1, scope: "fresh loopback Club to first tick", limits: CLUB_FIRST_TICK,
    status: missing.length ? "incomplete" : misses.length ? "miss" : "pass", missing, misses,
    totalBytes, fieldBytes, fieldResponses, responses: sum.firstTick?.responses ?? null,
    invertedClocks: sum.invertedClocks.length, uncertainBytes: sum.firstTick?.uncertainEncodedBytes ?? null,
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { check: { type: "boolean" } } });
  if (!positionals.length) {
    console.error("Usage: node tools/club-load.mjs [--check] run.json [...]");
    process.exitCode = 2;
  }
  const load = file => JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  for (const [i, file] of positionals.entries()) {
    try {
      const result = assessClubLoad(load(file), load(file + ".evidence.json"));
      console.log(JSON.stringify({ run: i + 1, ...result }));
      if (values.check && result.status !== "pass") process.exitCode ||= 1;
    } catch {
      console.error("Run", i + 1, "has missing or inconsistent Club evidence.");
      process.exitCode = 2;
    }
  }
}
