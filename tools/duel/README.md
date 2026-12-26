# APEX Club duel

Run one private, unranked race for two people on the same trusted network. Each driver sees a top-down chase view and the other car as a live ghost. Both cars use the pinned practice WASM, Club track, dry weather, default setup and trackside colliders in separate worlds. They can overlap. There is no car-to-car damage or drafting in this mode.

## Start a room

Use a recent Node.js (tested on 26). Run this command from the repository root.

```sh
node tools/duel.mjs --bind 192.168.1.20
```

Replace the example with your host PC’s private IPv4 address. Omit `--bind` for a loopback-only test in two browser windows. Use `--port 8792` to change the default port of 8791. Limit any firewall allowance to your private network. No npm install or cloud credentials are required for hosting.

On the shared development PC, use the existing job queue. This command reserves host resources for two players on separate devices.

```powershell
C:/Python313/python.exe C:/Users/ericr/beamng-mcp/artifacts/pc_queue/q.py run --name "APEX Club host" --cpu 2 --ram 1 -- node tools/duel.mjs --bind 192.168.1.20
```

1. Give each driver just their own full link printed in the terminal. Anyone with the link can control that seat. The host must be trusted. Keep the terminal open.
2. Both drivers choose **Ready**. Hold the accelerator through the three-second countdown. Use WASD or arrows to drive and hold Space for electric assist. Steering is speed-sensitive. Gears and wing requests are automatic. Touch devices have on-screen buttons.
3. Follow the dashed centre line and watch the brake cue. The first clean lap wins. Missing a checkpoint or exceeding the kernel’s track limits retires that car. The rival still has to finish. A same-tick finish is a draw. The race ends after three minutes if neither driver finishes.
4. Press Escape or choose **Retire** to stop driving. Choose **Rematch** on both screens to run again. Reload the same link to reconnect. Stop the host with Ctrl+C to invalidate both links.

## What the host enforces

- The only driving message is an exact seven-element JSON array carrying round, next sequence, action, steering, throttle, brake and boost. Both seats have the same digital controls. The host rejects unknown actions, fractional inputs, invalid ranges, repeats and out-of-order commands. A read-only handshake returns the next valid sequence.
- A monotonic host clock advances both simulations at 400 Hz before accepting a new command. Only the kernel can award checkpoint progress or finish ticks. Extra packets never buy more steps. After 250 ms without a valid packet, the host applies the brakes. After five seconds that car retires. A host stall over a second voids the race.
- Each start creates two separate 192-bit bearer tickets. The URL fragment stays out of HTTP paths. The host checks the exact Host and Origin for controls, accepts up to 128 bytes per command and limits each seat to 50 packets per second with a 12-packet burst. The client normally polls at about 30 Hz during the race. Only fixed public resources are served.
- This is plain HTTP for a trusted LAN. A hostile host can alter the simulation, a leaked link can be reused, and automated controls or a network attacker remain possible. Never port-forward this server to the internet. High latency also affects steering. For remote testing use an existing trusted encrypted private network with a supported private address.

## Costs and next steps

The duel runs entirely on the host PC. No race traffic, matchmaking, storage or replay upload goes to Cloudflare or GitHub. No workflow is added. Running the host still uses local resources. Existing repository CI or deployments retain their own billing terms.

A public ranked service would need independent authority, transport encryption, identity checks and abuse controls. A possible experiment would send only completed input logs to an independent verifier with hard quotas. It would still need a way to prove the live countdown and exclude automation. Keep these results off the ranked leaderboard.

Cloudflare Workers and Durable Objects have separate usage limits. A Worker receiving two players' 30 HTTP inputs per second could exhaust 100,000 daily free requests in about 28 minutes. A WebSocket relay would change the accounting. Durable Objects can also accrue active duration and storage usage, and operations can fail on the free plan when limits run out. [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) · [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)

GitHub Actions meters hosted compute and storage by plan and runner type. This host never starts a runner. [GitHub Actions billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions)

## Checks

Run `node --test tools/duel/test.mjs` for transport, authority, disconnection, results and a full Club lap against the pinned WASM. With the tools directory’s Playwright dependencies and Chrome installed, `node tools/duel/browser.mjs` exercises two isolated browser clients, reconnect and rematch. Use the shared queue for both on the development PC. Neither test sends a result to the public referee.
