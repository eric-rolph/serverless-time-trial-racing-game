# Apex under a traffic spike

The release criterion is that a new visitor can load the 3D game and drive with every referee request blocked. This is an availability design. Capacity at one million visitors is untested.

| Player action | Required services | Failure behavior |
| --- | --- | --- |
| Start, drive, restart, race local AI | Static files and the player's browser | No Worker request is required for the staged build. Personal bests and ghosts use local storage. |
| Open Standings | A dated static snapshot when one is available | House targets and personal times remain available. Show live times is optional. |
| Request live times or a driver's ghost | Referee | A recent board may be shown with its timestamp. Reading a snapshot cannot authorize a lap. |
| Start a ranked time trial | Referee challenge for the current event | After 1.2 seconds or a failed request, Ranked switches off. This run stays local even if the request later succeeds. |
| Finish a ranked lap | Signed submission, referee replay and ledger | Up to five retries. Where storage is available, the signed packet remains for the next ranked visit while the event and proof are valid. |
| Race a friend | Invitation exchange and direct WebRTC, with optional STUN | If a direct link fails, an operator can offer a limited private relay. Online races do not enter the ranked board. |

## Deployment

The existing rotation workflow stages the physics kernel, its byte copy and the circuit before Wrangler builds the site. In a release checkout, use Node 22.18 or newer, install the locked dependencies in `worker` and `tools`, and stage `worker/assets/{sim.wasm,sim_wasm.bin,track.bin}`. Use the same track and kernel for house laps. From the root run `npm --prefix worker run build`. Confirm the page contains `globalThis.apexCircuit` and both referenced files exist. A source-only development checkout still supports the practice endpoints.

Keep `[assets]` pointing at `dist` and leave Worker-first routing off. Only requests that match static assets get the [free static delivery path](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/). Keep [Workers Cache](https://developers.cloudflare.com/workers/cache/) disabled for this project. The optional named Cache API store for live boards is separate. No additional GitHub workflow, scheduled job or hosted relay is needed.

The build embeds the hashes used by the referee, publishes immutable files under `/f/`, and uses the smaller texture set on eligible phones. Full-resolution pictures remain available. Missing house laps are optional. The local AI grid and the radio use browser resources.

With `KEEP_BUILD_OF` set to the previous HTTPS deployment, the build also keeps its referenced files and tries one public standings read. Only a fresh, digest-matched board with matching track, simulation and world layout is published. It includes public times, driver names, keys and trust labels. The snapshot is fixed at deployment. A new rotation may have no matching board. Opening Standings in that case still makes no live request.

Live requests still count against the account. The browser shares concurrent reads and normally waits one minute between live refreshes. The Worker shares a verified snapshot locally for up to 60 seconds, with up to 15 seconds of browser caching inside that window. On an upstream error it can return marked stale data younger than five minutes within the same rotation. Without a usable copy it returns 503. An accepted result invalidates the local cache. Other locations converge on expiry. Old circuit identifiers return 409 before accessing storage. Replay verification, claims and rank decisions always use current records.

## Operating within the free plan

For one million visits in one UTC day, 5% of visitors making one live read and 5% starting a ranked run would already use 100,000 requests before submissions, ghost downloads, retries or other projects. This is arithmetic, not a prediction. [Workers Free](https://developers.cloudflare.com/workers/platform/limits/#daily-requests) and [KV Free](https://developers.cloudflare.com/kv/platform/pricing/) have different limits. A storage limit, CPU time or another account workload can constrain ranked traffic earlier.

- Run the local [quota check](QUOTAS.md) before and during promotion. It warns at 70% usage and becomes critical at 90%. It also flags Worker invocation errors. An unknown result requires checking the dashboard. It does not send alerts automatically.
- At a warning, compare account totals with Workers, KV, Durable Objects and AI dashboards. At critical usage, stop promotion and confirm a fresh visitor can play without the API. Avoid adding retries or switching to a paid plan automatically.
- Keep `REQUIRE_SESSION_PROOF=true`. Never accept an unverified local lap to clear a backlog.
- Leave `APEX_RELAY_URL` unset unless the host has independent network and cost controls. The [private relay](RELAY.md) caps forwarded data at 8 MiB per pair and 128 MiB per state database, including reservations across restarts. It does not bound internet-facing overhead. It is for selected pairs. A public TURN fleet would require its own budget. [Cloudflare Realtime pricing](https://developers.cloudflare.com/realtime/sfu/platform/pricing/)

## Release checks

Use the shared job queue on the development PC. Run the browser checks sequentially with Chrome and the bundled build.

```sh
npm --prefix worker exec -- tsc --noEmit -p worker/tsconfig.json
npm --prefix worker test -- --maxWorkers=4
node --test --test-concurrency=1 tools/duel-relay.test.mjs
node tools/viral-smoke.mjs --status 429
node tools/viral-smoke.mjs --status 503
node tools/online-smoke.mjs --dir dist
node tools/online-smoke.mjs --dir dist --relay
node tools/quota-watch.mjs --fixture worker/test/fixtures/quota-surge.json
```

The quota fixture intentionally exits 2. The local 3D checks use a simulated outage and a mock matching challenge. The relay check uses a loopback relay with a test proxy. The 1,000-read test in `worker/test/board-snapshot.test.ts` exercises request sharing with simulated storage. None of these establishes worldwide CDN capacity, successful NAT traversal on every network or production acceptance of a ranked lap.

Before promotion, repeat the cold-start check on the deployed build and actual phones, including slow mobile data and a failed API. Check two independent home or cellular networks. Compare account counters before and after a small controlled audience. Increase the audience in stages and confirm unranked play continues during a simulated referee outage. Arrange provider approval and a traffic budget before any large external load test.
