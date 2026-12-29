# Apex · Private racing

**Online rooms (2–8 drivers) and direct duels (2 friends, with room for two AI drivers).** Race one or three dry laps in stock AR-01s through a room code or a direct connection. All cars share the track and can collide. Results are unranked.

## Race in a room (up to 8 drivers)

1. Open [Apex](https://sttr-referee.ericrolph.workers.dev/) and select **Online → Room (up to 8 drivers)**.
2. Give yourself a name (up to 16 characters). Select **Create room** and share its six-character code, **Copy link**, **QR code** or **Share** if available. Your guest opens the link, checks the room and chooses **Join room**. Approve each expected driver by name. Anyone with the code can *ask*, so check with your friend if a name looks unfamiliar.
3. The host can switch between **1 lap** and **3 laps** and press **Start now** with at least two connected drivers. This starts everyone, even drivers who have yet to press **Ready**. If everyone marks themselves ready, the race starts automatically.
4. Room traffic goes through a Cloudflare SQLite Durable Object (`/api/room/<CODE>`, `RaceRoom`) with WebSocket Hibernation, so drivers do not exchange IP addresses with each other. The room keeps a 30-second catch-up buffer and expires automatically after 15 minutes (or clears from storage once empty in the lobby). Results stay unranked.
5. Each browser runs local 400 Hz WASM rollback with selective car rollback and an adaptive input-seal wait (45–110 ms, 150 ms cap). A car without fresh input for 250 ms becomes a contact-immune translucent ghost until 100 ms of fresh inputs return. An unexpected drop holds the seat for 15 seconds so the driver can reconnect.
6. The fast lane passes the shared working box. Stop at **27** and obey the release light. The room applies the limiter and fits medium tyres. The confirmed race and the local prediction both simulate the stop and approaching traffic.
7. The first driver across the finish line ends the race. Other active drivers are classified by distance on that tick, ahead of retirements. There are no extrapolated finish times. One remaining driver wins by elimination. A rematch request from another driver leaves your results on screen until you return to the grid or a new race starts.

A retired car shows its distance as a percentage and keeps its original seat in the classification, even if the host leaves and the room assigns new seats. If the room disconnects after sending the finish, the result stays available and the rematch button clears. Clients include the start time of their race in state checks and rematch requests. This prevents a late message from deciding a later race. Older clients without a time can finish existing sessions.
8. For local testing, `tools/multi-hub.mjs` runs the same shared room state machine (`worker/public/js/online-room-protocol.js`).

### What the link does

The hosted game builds a fresh HTTPS URL with just `?room=` and the code. The local QR encoder uses the identical URL. No QR service sees the link. When the browser refuses clipboard access, the game selects the text for manual copying. A different origin can use the code entry field.

Opening a link shows a preview. It cannot create a room, ask for a seat or take a driver's place. Join requests last up to 45 seconds. Leaving, changing host or starting the race cancels pending requests. Closing the last lobby connection ends that room. If another driver remains after a host leaves, the new host controls new requests. Stale links cannot open a new room. A browser reconnects through its separate seat credential, which is never included in the invitation.

The Worker distinguishes explicit creation, a request to join and a reconnect. Clients from before host approval should reload before creating or joining a room. Verify name and host independently when privacy matters. Display names are self-reported.

### Reproduce the room checks

From the repository root with tools and Worker dependencies installed, run these separately.

```sh
node tools/room-live-check.mjs gp.json gp --idle
node tools/room-live-check.mjs club.json club
node tools/room-live-check.mjs weekly.json week-902651
node tools/room-distance-check.mjs finish.json
node tools/room-browser-check.mjs screenshots
```

The first three use local workerd, SQLite and eight real WebSocket clients. They delay packets, interrupt one driver and replay every seat's sealed inputs through the kernel, including a staged pit visit. The full-distance check uses a virtual clock to compare eight independently simulated Club results with the timing tower. The browser check puts one Chrome instance into the eighth seat, with seven scripted peers. None submits a lap. Use separate folders for captures you want to keep.

The hub commits ordered inputs. It does not certify human driving or rank room results. A 30-second ring holds recent controls for catch-up. Room snapshots cover joins, disconnects and phase changes. While racing, the deadline timer keeps the actor active. A forced restart between snapshots can still interrupt a live race.

## Race a friend

### Send one private link

1. On the [current game](https://sttr-referee.ericrolph.workers.dev/) choose **Online**. The host can add two AI drivers, select three laps or keep the default one-lap duel. **Find internet routes** can help across networks.
2. Choose **Create duel link** and send it privately with **Copy link** or **Share**. If you're together, **QR code** shows the same link. Only send this to someone you trust. A direct race can disclose your IP address to the other driver. [WebRTC privacy](https://www.w3.org/TR/webrtc/#revealing-ip-addresses)
3. The guest opens the link and explicitly chooses **Join duel**. A preview cannot take the seat. The first valid claim uses the invitation. Both browsers pair automatically. Check the grid, lap count and connection estimate before selecting **Ready**.
4. Use the link within three minutes. **Back to grid** cancels a pending invitation. A disconnected or spent link needs a new invitation. If the browsers can't find a direct route, create a hosted room.

### Pair with manual codes on a LAN

1. Both drivers open [Apex](https://sttr-referee.ericrolph.workers.dev/) and refresh so the builds match. For the portable release, extract the entire ZIP on each PC. Install Node.js 22.18 or newer if needed. On Windows, open **Play-Club.cmd**. Elsewhere run `node tools/practice.mjs --visitor --open` from the extracted folder. Leave the terminal open while driving. A current desktop Chrome browser with WebGL 2 is the tested setup.
2. Both drivers choose **Online** on the starting screen. On the hosted game, choose **Use manual codes / offline LAN**. On portable builds the manual fields appear directly. Clear **Find internet routes** on both computers for a local-only connection. In a checkout use the same current dry circuit. The practice server listens on your own computer. Do not send your localhost address or open a router port.
3. Before pairing, the host can tick **Add two AI drivers** and **3 laps (no relay)** independently. Leave both off for a one-lap duel. The host selects **Create invite** and sends the entire code to the other driver in a private conversation. Treat the code as sensitive. It contains connection details, and a direct connection can reveal your IP address. Only pair with someone you trust. [WebRTC privacy](https://www.rfc-editor.org/rfc/rfc8827.html#section-6)
4. The other driver pastes that code, selects **Join**, then sends the complete reply code back. The host pastes the reply and selects **Connect**. The invitation window lasts three minutes. If a messaging app truncates long messages, send the code in a private text file.
5. Check the lap count, grid and connection estimate. Both choose **Ready** and keep the race tab visible. Wait for lights out. Drive with **W** to accelerate, **S** to brake, **A/D** to steer and **C** to change camera, or use your configured controls. Stock gearing, wings, brake bias and medium tyres apply for this race. Your saved solo setup stays intact.
6. Click **Mark** during the race to bookmark an incident privately. Both players can keep driving. The first driver to complete the agreed distance wins. An AI driver can win too. A missed gate, a track-limit penalty or an invalid lap clock puts that driver out. In a four-car race, the others continue until a valid finish, only one eligible car remains, both humans are out or time expires. The time limit is three minutes for a one-lap race and nine minutes for a three-lap race.
7. **Retire** ends the race for everyone and concedes to the other eligible human. Simultaneous retirements, tied finishes and timeouts give no winner. Hiding the race tab, losing the link or disagreeing on the outcome can void an unfinished race. There is no pause or reset. Both choose **Rematch** for another race with the same seats and distance. To change the distance, leave with **Back to grid** and create a fresh invite.

## Practise the online grid

On the dry circuit choose **Online → Race AI** for one opponent. Select **Add two AI drivers** for **Race 3 AI**. Both fields can race one or three laps. These opponents drive the same simulated cars used for a private race. All commands, including those for the second front-row car, are generated on this device. You can practise without an invite, WebRTC, relay, ranked session or another player.

Use Escape or **Pause** to put the local grid on hold. Leaving the tab also pauses it. Choose **Back to grid** to abandon an interrupted attempt without waiting for another driving frame. In local practice a single interruption above 700 ms pauses the race. Slow draws consume up to 100 physics ticks at once. With longer gaps below that pause threshold the local clock slows and retains the latest controls. It never changes a command already in the replay. **Mark** flags an incident and **Retire** ends your run. Watch the local replay before leaving the room or starting again. Your last saved online review stays intact. Competitive results and shareable evidence are disabled in this mode.

To check how much of a delay comes from your PC, save a report after practice and again after an online race. Use the same circuit, number of cars and graphics settings. The report identifies two- and four-car practice as `practice2` and `practice4`. Practice measures the first local physics step, with no peer confirmation. A difference between reports also includes variations in browser load and traffic. It cannot identify network time alone.

## Try a replay by yourself

In the portable build, leave the default circuit and dry conditions selected. Choose **Online → Open replay**, then select **Apex-Club-Example.json** from the extracted folder. This is a scripted race on Caldanche. In the source checkout use the [same recording](../worker/test/fixtures/club-race-v1.json) with dry track 916937. After a rotation, select **Watch on** followed by the circuit name. On an archived track, use **Replays**. This works while the circuit remains drivable in the static archive and the car and barrier versions match. If browser storage is blocked, choose the file again on that circuit. Choose the first contact at 1.83 s. Host and Guest were closing at 14 km/h. At 13.22 s the Guest and AI 1 were closing at 2 km/h. Tap either row to see its car.

Older reviews keep their original rules. Revision 1 uses the first AI drivers. Revision 2 adds a racing line, passing clearance, slip and load control, hybrid power and active aero. Revision 3 runs the human drivers’ enabled ABS and traction control on every physics tick in both race formats. Revision 4 adds three laps, retaining the same pedal assists. Revision 5 adds per-tick steering assistance for one lap and revision 6 includes the same steering for three laps. Both drivers need the current version to race. Refresh both browsers if pairing fails.

In Normal and Easy, a stick or touch slider can request steering assistance. The sender commits a signed stick demand every 25 ms. Both cars' controllers use their own current wheel slip, yaw and speed 400 times a second. A stale reading while turning left can otherwise trigger countersteer in the next right turn. The cockpit and replay show the angle actually applied. Direct steering wheels keep their calibration. For digital steering and unassisted sticks the game averages the ten small changes in steering over a command, slowing the return rate as the control crosses centre.

Each new input uses eight bytes. Steering, throttle and brake keep their original widths. The last two bytes are little-endian flags. The high byte is 0 for direct steering, 1 for lighter steering help, or 2 for full help. The two assisted modes encode signed demand as a fraction of the largest supported sensitivity (2.6). They cannot be combined with the handbrake or retirement. Both peers check the mode, include it in their input commitments and compare the steering controller state at checkpoints. Only the low five car flags reach the physics kernel. Earlier reviews still use seven bytes per input.


## Review a moment

Choose **Replay** at the finish or return to **Online** on the same circuit. The last race is kept on this device for up to seven days, subject to browser storage. Saving a new race replaces it. **Clear** removes the stored race. When storage is blocked, use **Save file** before leaving the result.

Pick a moment to pause at its exact tick. Select **−5 s** to watch the approach. Tap a driver's name to follow their car. The rows show the two cars involved, including AI. **Start** restores both human drivers.

- **Contact** shows the closing speed where the cars touched. It includes rotation and excludes sliding along the other car. **Impact** marks another damaging hit inside the half-second contact filter. Neither assigns fault.
- **AI 1 passes Guest** pauses as AI 1 draws level. The viewer waits for a full car length of separation for half a second before counting a pass. Lapping another car does not count as a pass for position. Stops, grid launches, off-track moves and collisions can suppress a marker. Time alongside measures overlap along the course.
- **Lap 2** and **Lap 3** jump to the selected driver's exact crossing of the start line.
- Select an elimination to see the car on its final tick. Track violations also appear automatically.
- **100→54%** shows how the car responded to a pedal input. The driver asked for 100% and the car applied 54%. A single value means the two agree to the nearest percent.
- Use the camera control or **C** for other angles. **Done** returns to the room.

Each driver can add 32 private marks. The file keeps the latest 96 automatic events. The viewer can reconstruct 32 extra impacts and examine up to 32 changes of order for passes. These calculations stay on the device. A void can still contain confirmed driving.

- To compare both viewpoints, open your replay, select **Compare**, and pick the other driver's exported file. Apex checks both drivers' exact inputs, simulation checkpoints, automatic incidents and outcome against the race already replayed here. If they agree, the other driver's marks appear in the incident list until you leave or compare again. Network timings can differ. When inputs disagree, the viewer jumps to the first affected tick of the open recording. Confirm that both files came from the same race. Matching files cannot identify either person or establish fault.
- **Save file** downloads a small JSON recording. Share it privately. The recipient selects **Open replay**. If a circuit switch is needed, the tab carries a temporary copy and removes it on first read. Only the circuit ID and a request to open the viewer appear in the link. The controls stay on the device. Opening a file does not overwrite their saved race. The file limit is 192 KiB for a single lap and 576 KiB for three laps. Imports with incompatible inputs, state checkpoints or results are refused.
- The file contains the paired controls, car count, circuit and version key, highlights, timing diagnostics and state checks. It excludes invite codes, addresses, driver names and account keys. The local replay runs the simulation again. The file is unsigned. It can help explain a collision but cannot establish intent or independently authenticate the players. Results are never submitted from a review.

**If pairing fails**, use fresh codes. Leave internet route discovery enabled on both computers for internet play. On the same LAN you can try turning it off. Some routers, carrier networks and firewalls prohibit direct connections. Try another connection or a private network you already share. [Why some WebRTC connections require TURN](https://webrtc.org/getting-started/turn-server)

**Private relay.** If **Online → Use a private relay** is visible, a trusted operator can give each driver a different one-use ticket. Paste your own ticket and select **Connect** within three minutes. Relay races stay at one lap. The operator can see and alter race traffic. There is no automatic fallback. [Setup and limits](RELAY.md)

**Multi-driver room (up to 8 humans).** Open **Online → Room (up to 8 drivers)** and choose **Create room** (or enter a friend's 6-character code and choose **Join room**). All drivers connect to the room hub (`/api/room/<CODE>`, a hibernating SQLite Durable Object) using compact binary input frames (12 bytes up, 10 + 8N bytes down — 74 bytes per tick for 8 full drivers). Each driver measures their own RTT and clock offset via an NTP-style min-RTT filter and sends inputs with an adaptive lead so differing latencies arrive inside the hub's bounded seal window without stalling faster drivers. Missing inputs hold the last verified command (masking retirement and shift pulses) and ghost a driver (`staleMask`) after 250 ms of silence so a lagging connection cannot collide with or wreck healthy cars; disconnecting drivers retire cleanly while the remaining grid finishes. Every client still runs the exact same 400 Hz WebAssembly simulation with per-seat prediction, bit-exact rollback and visual smoothing.

## How the race stays fair

- Each browser runs the same two or four cars. In a mixed race the two AI drivers start behind the humans. They compute their own controls locally from the common world at 40 Hz. Each car uses the same WebAssembly physics. Both verify the circuit, physics build, layout version, AI revision and initial simulation hashes. Each driver sees the other car in a contrasting local livery. Custom paints and driver names stay local.
- The lobby tries up to 12 short probes while you read the grid. Ready can proceed immediately. During the race, the millisecond display measures typical time from local sampling to verified input, which includes waiting for the other driver. It can exceed a network ping. A wait counts an episode when a due input is missing.
- Protocol v2 binds the field size into the match. Three-lap races also bind the lap count and race revision to the input commitments. Each browser checks the gates and lap clock on every crossing. Three start probes establish the launch clock and a shared initial buffer of 25–500 ms. It uses the median ping with an 18 ms allowance, limits the impact of outliers and rounds to 5 ms. A best ping over 450 ms prevents launch. If repeated packets arrive late, either browser can hold up to 150 ms of extra catch-up time. Input deadlines, timeouts and the adjudicated tick remain unchanged.
- Controls are sampled every 25 ms. During a delayed frame, the game reads keys and touch events at their recorded times and keeps separate histories for each controller. Untimed controller changes go to the latest group. A browser cannot recover hardware transitions that it never observed. [Gamepad timestamps](https://www.w3.org/TR/gamepad/#dom-gamepad-timestamp) Live online races run a separate predicted display world on the same 400 Hz WebAssembly physics so your steering, throttle, braking, engine audio and force feedback respond immediately without waiting for a round trip. If a peer's verified input differs from the held prediction, the display world rolls back bit-exactly to the confirmed simulation, replays forward and smoothly damps any visual offset. The confirmed world still uses only verified commit-reveal controls for checkpoints, contacts, replays, state checks and results. The review stores each confirmed pair once and reconstructs intermediate ticks before playback. Visual frames are interpolated with exact samples for marked moments.
- The driver’s request and assist switches are committed together. Each computer calculates the assisted pedals from the same tyre loads, temperature, slip and speed on the actual driving tick. This prevents a queued command from repeatedly applying ABS to old wheel slip. It cannot remove travel while a pedal change crosses the network. Pro passes through without these assists. The kernel receives only its usual five flag bits. AI rules and solo controls are independent.
- Each side sends a SHA-256 commitment before disclosing its controls. It includes the session, round, seat, input index and a fresh random salt. The other browser verifies the disclosure before moving either car. Late changes, duplicate or out-of-order inputs and values outside the control ranges fail verification. Each computer measures elapsed time independently.
- Both simulations calculate slipstream, front downforce loss, contact impulses, gate crossings and the winner. The protocol never accepts a remote position, speed or lap time. The browsers compare state hashes every simulation second and require matching final states, ticks and outcomes. A result stays outside personal bests, medal times, ranked laps and seasons.
- Direct WebRTC encrypts the data channel between drivers. The private exchange establishes which peer to trust. The application accepts one ordered data channel, limits messages to 1 KiB and caps queues, message rate and input lookahead. It requests no camera or microphone. [WebRTC security architecture](https://www.rfc-editor.org/rfc/rfc8827.html)

**Trust boundary.** One honest client can enforce what happens in its own race. A modified client can automate legal inputs, display a false result locally or refuse to finish. Two cooperating players can fabricate agreement. A competitive leaderboard would need independent verification of both input streams and separate measures against automation. Keep peer results unranked.

## Hosting decision

For a one-use duel the game opens a first-party signaling socket. The share link is an HTTPS page on the canonical origin. Its fragment contains a random lookup and guest credential. The browser removes the fragment on startup. Keep the link private. A forwarded copy, QR image or clipboard entry can still be used until it expires, is claimed or is cancelled.

The guest connects only on confirmation and submits the credential in the first message. The server checks the origin, applies the per-subnet request limit and permits one guest on the same actor as the host. Only a matching claim starts the offer and answer. The service processes both descriptions in memory and closes its sockets after the answer. The host keeps authority through its original socket. There is no saved signaling record or reconnect capability in the URL. Room credentials and relay tickets are separate. See [session handling](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) and the [Web Share API](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/share).

Manual pairing keeps the signaling exchange between the two drivers. Direct WebRTC sends racing data between them without the ranked referee. Optional Cloudflare STUN helps browsers discover reachable addresses. Cloudflare lists this service as free and unlimited. It carries no race data. [Cloudflare pricing](https://developers.cloudflare.com/realtime/turn/faq/)

Direct races need no Worker, database, GitHub Action or hosted signaling service. The optional WSS relay is disabled by default. Enabling it requires a separate host with its own network cost controls. A race data limit alone cannot bound the host's bill. See [Scaling](SCALING.md) for the rest of the game's infrastructure.

## Reproduce the checks in the source repository

For invitation checks, serve the built Worker assets with a local dry practice circuit. From the root use `node tools/invite-browser-check.mjs <port> <private-output-folder> <mode>` in the shared queue. Use `room` for approval, `duel` for automatic WebRTC, `cancel` for revocation, or `lan` to block HTTP after load and pair manually without STUN. Each run uses two isolated Chrome profiles on one machine. The HTTPS page maps to loopback and the Worker uses a local SQLite Durable Object. Clipboard denial and native share are simulated. Keep test images private. Verify both room PNGs with a local QR reader against `locator.txt`. For the one-time QR, compare the SHA-256 of the decoded URL to `digest.txt` without printing the URL. These runs leave physical phones, real operating system sharing and distant networks unverified.


- In `worker`, run `npx vitest run test/online-link.test.js test/online-race.test.js test/online-world.test.js test/online-grid.test.js test/online-controls.test.js test/review-events.test.js test/club-driver.test.js test/online-review.test.js`. These cover the ticket exchange, rate limits, mismatched builds, tampering, replay, timing, contacts, limits and a complete Club race.
- In the repository root with the tools dependencies and Chrome installed, run `node tools/online-smoke.mjs`. With a production build use `node tools/online-smoke.mjs --dir dist --delay 35` to add 35 ms one way, exercise both moving cars and cut one connection. Use `--grid` for four cars, a manual incident, file export, independent guest replay and rematch. In a separate run add `--lap` to replay a complete legal Club race through the browsers and compare it with offline physics. Use `node tools/online-smoke.mjs --grid --lap --three` to verify three laps, the live lap counter and both players’ replays against the offline simulation. Add `--rematch` to `--lap` to repeat the full distance over the same connection. For a functional check on a busy PC, add `--low` to use low graphics in the two temporary browser profiles. These loopback tests disable STUN and block external HTTP requests.
- Use the shared PC queue for the game and test jobs on the development machine. The Windows launcher detects that queue. Stop the local server with Ctrl+C when finished.

## Racing on different displays

The browser collects due controls at each 25 ms input deadline and on display frames. Both paths share the same slot number. The display loop starts the race. During a rendering delay the timer can advance up to ten verified 2.5 ms steps per wake while preserving the network buffer. Normally this starts after a 50 ms gap. A single earlier wake can help if the previous frame left more than 12.5 ms of backlog beyond the buffer, a verified input arrived within 25 ms and at least 12.5 ms have passed since that frame.

When an input is missing, the picture holds at the last verified pose. A buffer adjustment cannot move the picture back through an already displayed step. Both drivers and all AI cars use the same fraction of that step. No new messages or server calls are required. A busy browser can still delay both callbacks.

Run `node tools/online-delay.mjs --matrix --aids` for two drivers or add `--grid` for two drivers and two AI. Add `--frame-only` for the previous scheduler. The fixture uses real WebCrypto with separate virtual clocks, a 4.25 ms frame offset and a 1.5 ms scheduling allowance for each commitment, disclosure and deadline timer. The table shows the two-car results with the timer.

| Simulated round trip | Host / guest Hz | Sample to physics p95, host / guest | Scheduled time to physics p95, host / guest |
| ---: | ---: | ---: | ---: |
| 35 ms | 60 / 120 | 66.7 / 61.9 ms | 67.5 / 63.4 ms |
| 80 ms | 60 / 120 | 113.5 / 101.1 ms | 115 / 102.6 ms |
| 100 ms | 120 / 30 | 125 / 152.8 ms | 125 / 154.3 ms |
| 150 ms | 60 / 120 | 183.3 / 177.8 ms | 183.3 / 179.3 ms |
| 190 ms | 60 / 120 | 226.8 / 214.4 ms | 228.3 / 215.9 ms |
| 200 ms | 60 / 120 | 233.3 / 227.8 ms | 233.3 / 229.3 ms |

Scheduled time includes the wait to poll controls. Sampling earlier can increase the time a sample spends waiting for physics. At 100 ms round trip with a 30 Hz guest, that guest sampled 29.3 ms late at p95 with frame polling and 1.5 ms late with the timer. Scheduled time to physics fell from 162.6 to 154.3 ms while sample to physics rose from 133.3 to 152.8 ms. These measurements exclude device, rendering and display latency.

Both schedulers reproduced all car hashes and the result in 15 of 16 cases per grid, finishing on tick 30,201 with two cars or 27,699 with four. A 950 ms freeze voided the remaining case on each grid. With 35 ms round trip, 60/30 Hz displays and a recurring 100 ms delay, stalled host/guest frames fell from 82/76 to 8/2 in the duel and from 76/70 to 8/2 with AI. The longest pause fell from 100/100 to 83.3/66.7 ms. At 150 ms round trip with a 350 ms guest freeze, the largest catch-up step remained 27.5/62.5 ms.

For a real browser check run `node tools/online-smoke.mjs --dir dist --grid --lap --profile` after building the site. In one local two-browser run on a Ryzen 7 9800X3D and RTX 5090, p95 input lateness fell from 16.4/17.3 to 9.9/10.3 ms. The negotiated buffer changed from 40 to 35 ms. Repeat on the target machines and network before drawing conclusions about driving feel.

### Check your own controls

After an online race open **Setup → Display → Save report** on each PC before starting the next drive. Compare the `controls` sections of the two local `apex-drive.json` files. Each PC uses its own clock. No peer messages, addresses, controller values or player identifiers are in this section. The report stays on your PC unless you choose to share it. For a local baseline, use the same menu after a practice grid.

| Field | What one sample measures |
| --- | --- |
| `sampleLateMs` | Scheduled sampling time to actual collection. Large values can come from a busy browser. |
| `sampleToPhysicsMs` | Collection to the first verified physics step using that input group. Includes all local queuing, confirmation and pacing. |
| `dueToPhysicsMs` | Scheduled sampling time to that step. Compare this to the online delay fixture. |
| `sampleToSubmitMs` | Collection to the end of CPU submission for the frame processing that group. |
| `over150` | Count of retained groups taking over 150 ms from sample to submission. This threshold is a diagnostic, not a verdict on playability. |

Each series lists the median, 95th percentile, 99th percentile and maximum in milliseconds. Compare each series directly. The slowest samples can be different for each stage, so adding percentiles gives misleading results. Both reports can show low sample lateness and long verification waits. A delay before submission can also reflect the work to draw a frame.

These are local software measurements. They exclude time before collection, including USB polling and the wait for a 25 ms group. They cannot measure display scanout, completed GPU work, visual interpolation or reaction time. A race result and a drive report serve different purposes. The timing file cannot prove a driving offence.

Only active frames in an online race or its local practice grid contribute. Each applied group counts once even if a frame catches up with multiple groups. Retiring, waiting without stepping, menus and replays add none. `groups` counts up to the most recent 8,192 groups (204.8 seconds at full cadence). `totalGroups` includes earlier groups in this drive and `truncated` tells you if the window wrapped. Frame times have their own window. A new drive, target, drawing buffer or race mode resets the data.

## Following one car

The main pedals, rev lights, battery and lock warning follow the selected car, including an AI driver. The smaller rows keep both human requests visible. At the start, the pedals are at rest. At retirement the controls still describe the last driving tick. The retire message advances no physics.

The viewer rebuilds the sixteen wheel positions, steering angles, rotations, tyre loads and temperatures from a four-car recording. The tyre audio uses each wheel's slip. Stepping back restores the wing position. The hands use the steering command because replays contain no device calibration. Pausing at either driver's mark shows the simulated pose at that tick. If Compare needs a pose between stored frames, it replays the open recording locally and checks the race again before adding the marks. You can keep watching, choose a different file or close the viewer while it works. Neither file changes. For a differing input the pose comes from the open recording. Between stored poses the viewer interpolates the visuals and reads the selected tick's inputs.

## When the connection changes

A fast display can paint the same car position twice while the next pair of inputs is in transit. Apex keeps up to 40 recent observations from verified pairs. A short history tracks the typical exchange. The slower end of the longer history determines whether to hold up to 16 ms extra for ordinary variation, with up to 6 ms more when input timers are repeatedly late. On a consistently faster connection, the browser gradually gives back up to 100 ms of unused launch delay. It keeps at least one 25 ms group of delay. A missing input stops advancement and uses up the recovered time.

When inputs arrive less than 4 ms apart, Apex counts them as one batch. The quickest exchange still feeds the timing display. The longest wait from a scheduled sample tells the browser whether the first pair regularly arrives late. This can set aside up to 10 ms within the existing allowance. On a steady connection that reserve falls back to zero. Both drivers still have to verify every input.

Run `node tools/online-delay.mjs --links --aids`, then repeat with `--grid`. Use `--seed=2198933` for a second packet sequence. These are simulated ordered links. A retry delays subsequent packets. The table compares the default sequence against the same harness with the previous scheduler at 6db6c49. Each cell uses the larger reading of the two drivers. A held frame is a paint after movement starts with no physics step. Times measure the scheduled input deadline to the first physics step for that group, excluding the first four seconds.

| Connection | Grid | Held frames before / after | Median before / after | p95 before / after |
| --- | --- | ---: | ---: | ---: |
| 35 ms round trip at 60 Hz | Duel | 0 / 0 | 63.4 / 63.4 ms | 71.8 / 71.8 ms |
| 70 ms with ±22 ms each way at 120 Hz | Duel | 399 / 83 | 97.6 / 110 ms | 114.3 / 114.3 ms |
| Same variation at 120 Hz | Four cars | 358 / 76 | 97.6 / 110 ms | 114.3 / 114.3 ms |
| 135 ms dropping to 35 ms after two seconds at 60 Hz | Both | 0 / 0 | 163.4 / 75.8 ms | 171.8 / 117.5 ms |

Smoother motion can cost some response time. At 120 Hz the longest gap between advances fell from 33.3 to 25 ms, while median delay rose by 12.4 ms. If the improvement lasted only nine seconds, the sudden return to 135 ms caused three held frames and a 50 ms gap. A 350 ms outage still interrupted motion for 316.7 ms. A 950 ms outage voided the race on both grids. This adjustment adds no packets, relay, prediction or change to how results are decided.

### While the browser is drawing

A busy frame can delay reading the controller, sending a commitment or receiving the other driver's disclosure. Each browser now measures its own sampling lateness separately from the link. It builds a small reserve gradually, then limits catch-up on short frames. The cars still need both verified inputs to move. The start time, sample deadlines, 400 Hz simulation, checks and timeout stay the same.

To exercise this, run `node tools/online-delay.mjs --links --busy --aids --grid`. Repeat with `--seed=38423`, then remove `--grid` and use `--seed=2198933`. The fixture blocks handlers for 35–85% of each virtual display period, up to 20 ms, from lights out. It uses actual WebCrypto and WASM. Compare the same fixture with the scheduling code from 2f03863.

| Test | Held frames across both drivers before / after | Finishes with matching hashes |
| --- | ---: | ---: |
| Four cars, default sequence | 532 / 410 | 15 of 15 |
| Four cars, second sequence | 526 / 381 | 15 of 15 |
| Duel | 587 / 440 | 15 of 15 |

The count covers completed races. Each sequence also voided a 950 ms outage. Across 90 driver results, 73 kept the same median delay and 87 kept the same p95. The largest increase in either was 8.4 ms. No driver had more held frames or a longer maximum pause. A sustained 350 ms outage still stopped the cars for up to 316.7 ms.

For local browser measurements run `node tools/online-smoke.mjs --grid --lap --profile --both-hd --timing --delay 15 --out path/to/new-report` with the unbundled client. Both windows run at 1920 × 1080. The timing files record relative timestamps and tick indices. The link report measures sampling lateness separately from the time between the input deadline and the first confirmed tick. These measurements include the start and exclude scanout. To measure the production bundle, replace `--timing` with `--dir dist`. Use `--cpu-profile` separately for a host CPU profile. Keep all diagnostics and invite screenshots private.

Two local Chrome windows share one machine. In one instrumented four-car run with 15 ms added each way, the peers finished on tick 27,699 with the same winner and car states as the offline race. They recorded 22 and 14 held frames and p95 application delays of 149.8 and 152.1 ms. The host averaged 61.9 fps, the guest 56.4 fps. This run missed the 60 fps target. Browser load and route conditions matter even on a short link.

## Local timing comparison

Run `node tools/online-delay.mjs` from the repository root for the repeatable delay experiment. Protocol v2 in the local multiplayer branch was compared with the multiplayer release at commit 63caacf. These tests use the same scripted Club lap in two copies of the real online simulation with a virtual clock. Both versions finished on tick 29,948 with the same driver winning in 14 of the 16 scenarios. Each refused a 451 ms launch and voided a 950 ms interruption.

The p95 is the host time by which 95% of sampled inputs had reached physics. It excludes the device, rendering, actual cryptography scheduling and display delays. Steady cases use 60 frames per second unless marked.

| Round trip or disruption | Previous p95 | New p95 | Previous stalled frames | New stalled frames |
|---|---:|---:|---:|---:|
| 20 ms | 83.3 ms | 50 ms | 0 | 0 |
| 35 ms | 116.7 ms | 66.7 ms | 0 | 0 |
| 50 ms | 116.7 ms | 83.3 ms | 0 | 0 |
| 75 ms | 133.3 ms | 100 ms | 0 | 0 |
| 100 ms | 166.7 ms | 133.3 ms | 0 | 0 |
| 150 ms | 216.7 ms | 183.3 ms | 0 | 0 |
| 160 ms | 233.3 ms | 183.3 ms | 0 | 0 |
| 190 ms | 250 ms | 216.7 ms | 0 | 0 |
| 450 ms | 516.7 ms | 483.3 ms | 0 | 0 |
| 35 ms at 30 fps | 133.3 ms | 66.7 ms | 0 | 0 |
| 35 ms with recurring 100 ms spikes | 116.7 ms | 116.7 ms | 146 | 81 |
| 35 ms rising to 135 ms | 150 ms | 150 ms | 1459 | 7 |
| 160 ms split 105 / 55 | 233.3 ms | 183.3 ms | 0 | 0 |
| 35 ms with a single 350 ms gap | 116.7 ms | 66.7 ms | 15 | 18 |

A stalled frame is one where the host was due to advance but verified controls were missing. The in-game wait counter groups consecutive blocked frames into one episode. The shorter initial buffer makes isolated interruptions more visible. During a 350 ms delivery gap, the longest pause rose from about 267 to 317 ms. On a sustained ping increase the new policy reduced the number of stalls, with a 100 ms longest pause compared with 50 ms previously. Real household connections may behave differently.

### Verify a hosted rematch locally

Run `node tools/room-browser-check.mjs <output-directory>` from the repository root with an isolated browser profile. A local Worker admits seven peers and a browser, checks ghost recovery, retires the browser driver and reassigns seats after the host leaves. No internet opponents are involved. The optional final argument selects a disconnect case.

| Argument | When the socket closes |
| --- | --- |
| `0` (default) | After a win appears |
| `pinned` | After another driver opens the next lobby while the winner is reading results |
| `200` | Before a delayed finish paints. This case also delivers the previous finish, next start and sealed controls together |
| `600` | Before a delayed finish paints, beyond the first reconnect timer |
