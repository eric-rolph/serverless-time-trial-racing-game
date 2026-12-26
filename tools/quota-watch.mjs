#!/usr/bin/env node
// Local, read-only Cloudflare Free usage check. See docs/QUOTAS.md.
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const usage = "node tools/quota-watch.mjs (--live | --fixture FILE) [--json]";
const states = ["OK", "WARNING", "CRITICAL", "UNKNOWN"];
const limits = { read: 100_000, write: 1_000, list: 1_000, delete: 1_000 };
const query = `query ApexUsage($account: string!, $start: Time!, $end: Time!, $day: Date!) {
  viewer {
    accounts(filter: {accountTag: $account}) {
      workersInvocationsAdaptive(limit: 1, filter: {datetime_geq: $start, datetime_leq: $end}) {
        sum { requests errors }
      }
      kvOperationsAdaptiveGroups(limit: 16, filter: {date_geq: $day, date_leq: $day}) {
        dimensions { actionType }
        sum { requests }
      }
    }
  }
}`;

const valid = n => Number.isSafeInteger(n) && n >= 0;
const unknown = reason => ({ status: "UNKNOWN", reason, metrics: [] });

// Cloudflare aggregates across all scripts and namespaces, grouped only by KV action.
// Empty datasets can also mean no usage yet. Never turn missing data into zeroes.
export function assess(body) {
  if (body?.errors != null && (!Array.isArray(body.errors) || body.errors.length)) {
    return unknown("Cloudflare returned GraphQL errors. Check token permissions and dataset access.");
  }
  const accounts = body?.data?.viewer?.accounts;
  if (!Array.isArray(accounts) || accounts.length !== 1) return unknown("Expected exactly one Cloudflare account.");
  const workers = accounts[0]?.workersInvocationsAdaptive;
  const totals = Array.isArray(workers) && workers.length === 1 ? workers[0]?.sum : null;
  const metrics = [];
  function measure(name, value, limit, warn = 70, critical = 90) {
    if (!valid(value) || !valid(limit)) return metrics.push({ name, status: "UNKNOWN" });
    const percent = limit ? value / limit * 100 : 0;
    const status = percent >= critical ? "CRITICAL" : percent >= warn ? "WARNING" : "OK";
    metrics.push({ name, value, limit, percent, status });
  }
  measure("Worker requests", totals?.requests, 100_000);
  const errors = valid(totals?.errors) && totals.errors <= totals.requests ? totals.errors : null;
  measure("Worker errors", errors, totals?.requests, 1, 5);

  const rows = accounts[0]?.kvOperationsAdaptiveGroups;
  const kv = new Map();
  if (Array.isArray(rows)) {
    for (const row of rows) {
      const action = row?.dimensions?.actionType;
      if (typeof action !== "string" || !Object.hasOwn(limits, action) || kv.has(action)) return unknown("Unexpected KV groups. Check the analytics response.");
      kv.set(action, row?.sum?.requests);
    }
  }
  for (const [action, limit] of Object.entries(limits)) {
    if (action === "read" || action === "write" || kv.has(action)) measure("KV " + action + "s", kv.get(action), limit);
  }
  const status = states[Math.max(...metrics.map(m => states.indexOf(m.status)))];
  const reason = status === "UNKNOWN" ? "Some totals are missing or invalid. Check Workers and KV in the dashboard." : undefined;
  return { status, reason, metrics };
}

async function live(env, request, now) {
  const account = env.CLOUDFLARE_ACCOUNT_ID, token = env.CLOUDFLARE_ANALYTICS_TOKEN;
  if (!account?.match(/^[0-9a-f]{32}$/i) || !token?.trim()) {
    return unknown("Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_ANALYTICS_TOKEN with Account Analytics Read.");
  }
  const end = now().toISOString(), day = end.slice(0, 10), start = day + "T00:00:00.000Z";
  const response = await request("https://api.cloudflare.com/client/v4/graphql", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000),
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ query, variables: { account, start, end, day } }),
  });
  if (!response.ok) return unknown("Cloudflare analytics failed with HTTP " + response.status + ".");
  const body = await response.json();
  if (!now().toISOString().startsWith(day)) return unknown("UTC day changed during the request. Run again.");
  return { ...assess(body), start, end };
}

export async function run(args, { env = process.env, request = fetch, now = () => new Date(), print = console.log } = {}) {
  let values;
  try {
    ({ values } = parseArgs({ args, options: {
      live: { type: "boolean" }, fixture: { type: "string" }, json: { type: "boolean" }, help: { type: "boolean", short: "h" },
    } }));
  } catch { /* Never echo arbitrary arguments, response bodies or fetch errors. */ }
  if (values?.help) { print(usage); return 0; }
  const source = values?.live ? "live" : values?.fixture ? "fixture" : "none";
  let result;
  try {
    if (!values || !!values.live === Object.hasOwn(values, "fixture") || values.fixture === "") result = unknown(usage);
    else if (values.fixture) result = assess(JSON.parse(await readFile(values.fixture, "utf8")));
    else result = await live(env, request, now);
  } catch {
    result = unknown(source === "fixture" ? "Cannot read the JSON fixture." : "Cloudflare analytics unavailable. Check connectivity and credentials.");
  }
  if (values?.json) print(JSON.stringify({ source, ...result }));
  else {
    print(result.status + "  Cloudflare Free account estimates  " + (result.end ?? source));
    for (const m of result.metrics) {
      const detail = m.status === "UNKNOWN" ? "" : "  " + m.value + "/" + m.limit + " (" + m.percent.toFixed(2) + "%)";
      print(m.status.padEnd(9) + " " + m.name + detail);
    }
    if (result.reason) print(result.reason);
  }
  return states.indexOf(result.status);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) process.exitCode = await run(process.argv.slice(2));
