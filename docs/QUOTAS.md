# Check Cloudflare usage

Use Node from the repository root before a traffic spike and during it. The check runs once on the operator’s machine. It creates no scheduled jobs, sends no player telemetry and changes no Cloudflare settings.

## Try the offline example

```sh
node tools/quota-watch.mjs --fixture worker/test/fixtures/quota-surge.json
```

The sample intentionally exits with code 2. Its 74,000 Worker requests trigger a warning and 940 KV writes are critical. Replace the file with a saved response in the same GraphQL format for offline analysis.

## Check the account

1. Create an [Account Analytics Read token](https://developers.cloudflare.com/analytics/graphql-api/getting-started/authentication/api-token-auth/) scoped to the account that hosts Apex.
2. Supply `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_ANALYTICS_TOKEN` to the process through your local secret manager. Keep both out of browser code. The tool ignores deployment credentials.
3. Run `node tools/quota-watch.mjs --live`. Add `--json` to either command for machine-readable output.

Only `--live` contacts Cloudflare. One read-only query covers all [Worker scripts](https://developers.cloudflare.com/analytics/graphql-api/tutorials/querying-workers-metrics/) and [KV namespaces](https://developers.cloudflare.com/kv/observability/metrics-analytics/) since 00:00 UTC, including other projects sharing the account. Requests served directly by [Workers Static Assets](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/) do not consume the Worker request quota.

## Interpret the result

| Exit | Result | Daily usage | Worker errors |
| --- | --- | --- | --- |
| 0 | OK | Under 70% | Under 1% |
| 1 | Warning | At least 70% | At least 1% |
| 2 | Critical | At least 90% | At least 5% |
| 3 | Unknown | Missing or invalid data | Query or configuration problem |

The highest level wins. Missing Worker requests, errors, KV reads or writes always produce **Unknown**, even on a quiet day. Explicit zeroes are valid. For errors the denominator is Worker requests. The count measures invocation failures and can miss application-level HTTP errors.

The tool uses [Workers Free limits](https://developers.cloudflare.com/workers/platform/limits/#daily-requests) of 100,000 requests per day and [KV Free limits](https://developers.cloudflare.com/kv/platform/pricing/) of 100,000 reads and 1,000 writes per day. It checks list and delete counts when present, each against 1,000 per day. All reset at midnight UTC. The warning thresholds are local operating choices.

At a warning, compare account totals with individual scripts and namespaces in the dashboard. At critical usage, pause promotional traffic, check whether ranked submissions are failing and verify that driving still works without the referee. For an unknown result, check token permissions, connectivity and the dashboard before relying on the numbers.

These [sampled analytics](https://developers.cloudflare.com/analytics/graphql-api/sampling/) can lag a sudden surge. KV billing counts keys, which can differ from requests for bulk operations. This check does not enforce a spending cap, detect paid plans, monitor a relay, or measure Durable Objects and Workers AI usage.

## What the standings read

The free plan allows [5 million rows read per day](https://developers.cloudflare.com/durable-objects/platform/pricing/) in SQLite Durable Objects. With N drivers on a circuit:

| Request | Rows read | How often |
| --- | --- | --- |
| First hundred | about 200 + N | Once a minute for each Cloudflare location that is asked |
| Page p after it | about 100 p + 100 + N | The same, at most 50 pages |
| Own place (`/api/place`) | N + 1 | Only for a driver who is not among the first hundred |
| Posted lap | about N | Once for each lap |
| Cup (`/api/cup`) | at most 12 events × 8 laps (up to 32 where several share the eighth time), and 24 for each driver in it: under 2,500 | Every five minutes for each location that is asked |
| Own rating (`/api/driver`) | at most 48 | When the driver page opens |

The count is exact because it is counted. From about 3,000 drivers on one circuit, keep the number of drivers in a row of its own instead.
