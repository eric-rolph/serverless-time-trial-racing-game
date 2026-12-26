# Apex · Online duel

**Two drivers. One dry lap. Stock AR-01s.** You can race a friend in the 3D game from two computers. Both cars share the track and can collide. The race is private and unranked.

## Race a friend

1. Both drivers open the [live game](https://sttr-referee.ericrolph.workers.dev/) or use matching local builds. For the portable release, extract the entire ZIP on each PC. Install Node.js 22.18 or newer if needed. On Windows, open **Play-Online.cmd**. Elsewhere run `node tools/practice.mjs --visitor --open` from the extracted folder. Leave the terminal open while driving. A current desktop Chrome browser with WebGL 2 is the tested setup.
2. Both drivers choose **Online** on the starting screen. In a checkout use the same current dry circuit. The practice server listens on your own computer. Do not send your localhost address or open a router port.
3. One driver selects **Create invite** and sends the entire code to the other driver in a private conversation. Treat the code as sensitive. It contains connection details, and a direct connection can reveal your IP address. Only pair with someone you trust. [WebRTC privacy](https://www.rfc-editor.org/rfc/rfc8827.html#section-6)
4. The other driver pastes that code, selects **Join**, then sends the complete reply code back. The host pastes the reply and selects **Connect**. The invitation window lasts three minutes. If a messaging app truncates long messages, send the code in a private text file.
5. Both choose **Ready** and keep the race tab visible. Wait for lights out. Drive with **W** to accelerate, **S** to brake, **A/D** to steer and **C** to change camera, or use your configured controls. Stock gearing, wings, brake bias and medium tyres apply for this race. Your saved solo setup stays intact.
6. The first valid finisher wins. A missed gate, a track-limit penalty, an invalid lap clock or **Retire** concedes the race. Simultaneous finishes, simultaneous faults and the three-minute time limit give no winner. A hidden race tab, disconnection, prolonged stall or disagreement voids an unfinished race. There is no pause or restart. After the result, both can choose **Rematch**, or leave with **Back to grid**.

**If pairing fails**, use fresh codes. Leave internet route discovery enabled on both computers for internet play. On the same LAN you can try turning it off. Some routers, carrier networks and firewalls prohibit direct connections. Try another connection or a private network you already share. [Why some WebRTC connections require TURN](https://webrtc.org/getting-started/turn-server)

**Private relay.** If **Online → Use a private relay** is visible, a trusted operator can give each driver a different one-use ticket. Paste your own ticket and select **Connect** within three minutes. The operator can see and alter race traffic. There is no automatic fallback. [Setup and limits](RELAY.md)

## How the race stays fair

- Each browser runs both cars from the same two grid positions. Both verify the circuit, physics build, layout version and initial simulation hashes. Each driver sees the other car in a contrasting local livery. Custom paints and driver names stay local.
- Three round-trip probes establish a common start using the fastest sample. Both choose inputs every 25 ms. The game buffers 75–500 ms depending on round-trip time. It steps each approved pair ten times at 400 Hz. Delayed controls can feel less responsive than solo driving.
- Each side sends a SHA-256 commitment before disclosing its controls. It includes the session, round, seat, input index and a fresh random salt. The other browser verifies the disclosure before moving either car. Late changes, duplicate or out-of-order inputs and values outside the control ranges fail verification. Each computer measures elapsed time independently.
- Both simulations calculate slipstream, front downforce loss, contact impulses, gate crossings and the winner. The protocol never accepts a remote position, speed or lap time. The browsers compare state hashes every simulation second and require matching final states, ticks and outcomes. A result stays outside personal bests, medal times, ranked laps and seasons.
- Direct WebRTC encrypts the data channel between drivers. The private exchange establishes which peer to trust. The application accepts one ordered data channel, limits messages to 1 KiB and caps queues, message rate and input lookahead. It requests no camera or microphone. [WebRTC security architecture](https://www.rfc-editor.org/rfc/rfc8827.html)

**Trust boundary.** One honest client can enforce what happens in its own race. A modified client can automate legal inputs, display a false result locally or refuse to finish. Two cooperating players can fabricate agreement. A competitive leaderboard would need independent verification of both input streams and separate measures against automation. Keep peer results unranked.

## Hosting decision

Drivers exchange connection codes themselves. Direct WebRTC sends racing data between them without the ranked referee. Optional Cloudflare STUN helps browsers discover reachable addresses. Cloudflare lists this service as free and unlimited. It carries no race data. [Cloudflare pricing](https://developers.cloudflare.com/realtime/turn/faq/)

Direct races need no Worker, database, GitHub Action or hosted signaling service. The optional WSS relay is disabled by default. Enabling it requires a separate host with its own network cost controls. A race data limit alone cannot bound the host's bill. See [Scaling](SCALING.md) for the rest of the game's infrastructure.

## Reproduce the checks in the source repository

- In `worker`, run `npx vitest run test/online-link.test.js test/online-race.test.js test/online-world.test.js`. These cover the ticket exchange, rate limits, mismatched builds, tampering, replay, timing, contacts, limits and a complete Club race.
- In the repository root with the tools dependencies and Chrome installed, run `node tools/online-smoke.mjs`. With a production build use `node tools/online-smoke.mjs --dir dist --delay 35` to add 35 ms one way, exercise both moving cars and cut one connection. Add `--lap` to replay a complete legal Club race through the browsers and compare it with offline physics. These loopback tests disable STUN and block external HTTP requests.
- Use the shared PC queue for the game and test jobs on the development machine. The Windows launcher detects that queue. Stop the local server with Ctrl+C when finished.
