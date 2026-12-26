# Private relay for an Apex duel

Direct WebRTC is the default. The relay stays disabled unless an operator provisions it and explicitly sets a fixed WSS address at build time. No public ticket API, Cloudflare service or GitHub runner is required.

## Before enabling it

Use an existing host with unmetered connectivity or an independent, provider-enforced network cap. **Leave the relay off if you cannot bound the host's bill.** The application caps race data. TLS setup, failed connections, control traffic, TCP retransmissions, abuse, server costs and reverse proxy traffic still exist outside that budget. Never expose the Node listener to the internet.

One operator issues one ticket per driver. Send each driver only their own ticket through a private channel. WSS encrypts each leg. The operator can see, delay or change traffic. The two clients still run the [same unranked checks](ONLINE.md#how-the-race-stays-fair).

## Operator setup

Use Node.js 22.18 or later in a dedicated checkout. From its root, install the relay dependency and initialize a new **private directory outside the checkout and web root**. Substitute the exact HTTPS game origin and your desired lifetime allowance. Here two rooms reserve at most 16 MiB.

```sh
npm --prefix tools ci --omit=dev --ignore-scripts
node tools/duel-relay.mjs init ../apex-private https://sttr-referee.ericrolph.workers.dev 2
node tools/duel-relay.mjs serve ../apex-private 8798
```

1. Forward only `/duel` on an existing TLS reverse proxy to `127.0.0.1:8798`. Preserve the Origin and WebSocket upgrade headers. Limit connection attempts and bandwidth there. Disable payload logging. Keep the single SQLite database on reliable local storage and restrict access to the relay account.
2. Set `APEX_RELAY_URL=wss://your-relay-host/duel` in the game build environment, replacing the hostname. Build the game normally. The address is public. Never put credentials in this setting.
3. When two drivers need the relay, issue a pair from a private terminal. Leave this command out of CI logs.

```sh
node tools/duel-relay.mjs status ../apex-private
node tools/duel-relay.mjs tickets ../apex-private
```

4. Each driver opens **Online → Use a private relay**, pastes their own ticket and chooses **Connect**. Both must connect within three minutes of issuance. They can then choose **Ready**. If pairing fails, try a direct race. Issuing another pair permanently spends another allowance.
5. To disable the relay, stop its process, close the proxy route and rebuild without `APEX_RELAY_URL`.

## Limits and failure behavior

- Each pair reserves 8 MiB in a [durable SQLite transaction](https://www.sqlite.org/pragma.html#pragma_synchronous) before the CLI displays either ticket. The maximum is 16 rooms and 128 MiB in total for this database, across restarts. There are no refunds, scheduled renewals or automatic replacements. Never duplicate, roll back or recreate the state to recover spent capacity. Missing or corrupt state blocks new grants.
- Each ticket is 32 random bytes encoded as 43 base64url characters without padding. The database stores only its hash. The first text frame must be `APEX-RELAY-1 <ticket>` within five seconds. Both tickets are consumed before the server sends `READY 0` and `READY 1`. Tickets in URLs are refused.
- A paired room lasts up to five minutes. Each side can send up to 120 messages per second with a burst of 72. Only JSON array text up to 1,024 UTF-8 bytes is accepted. Forwarded frames, ready messages and keep-alive replies share one byte allowance, including their WebSocket headers. The queue limit per receiving socket is 64 KiB. An invalid packet, exhausted budget, slow receiver or dropped peer ends the connection for both drivers.
- Run `node --test --test-concurrency=1 tools/duel-relay.test.mjs` to exercise the actual game transport on loopback and verify rejection, pairing, persistence and byte accounting. Separately check the TLS proxy and network limits before allowing external users.
