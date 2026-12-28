# Trackside audio

The ten MP3 banks under `worker/public/field` add 35 distinct prepared recordings to the game. The [catalog](../worker/public/js/field-catalog.js) lists the exact source IDs, offsets and lengths in 48 kHz stereo frames. Each ID occupies one slice. Multiple race events can use that slice. The driver's radio has its own banks and is counted separately.

| Bank | IDs | Event or input |
| --- | ---: | --- |
| launch | 2 | Lights out in a live race |
| booth | 3 | New leader, leader entering the last lap, chequered flag |
| post | 2 | A staffed yellow flag or a severe accident or fire |
| support | 4 | Overtake, fast car, wheel-to-wheel contact, confirmed safe exit |
| react | 9 | Surprise, near miss, loss of position, distress, relief |
| applause | 6 | Start, place gained, lead, strong sector, finish, record |
| turnstiles | 2 | Nearby grandstand or small spectator group |
| power | 3 | Engine speed, throttle, braking and overrun |
| rush | 2 | Close, approaching car on a dry track |
| spray | 2 | Close, approaching car in the wet |

## Listening and coverage

| Check | Unique IDs |
| --- | ---: |
| Present in the ten release banks | 35 |
| Mapped to events or continuous motion | 35 |
| Individually rendered at 44.1 kHz and 48 kHz | 35 at each rate |
| Produced sound on directed event and motion paths at 48 kHz | 35 |

The last two checks used Chrome's offline Web Audio mixer. A 74-second sequence supplied scripted race events, car motion and listener positions. Each source had a separate measurement after its filter and pan, before the group fader. The sequence was also checked by ear. These counts describe controlled coverage. A driving session can play fewer recordings because of distance, settings, cold loads, radio priority and cooldowns.

Run `npm --prefix worker run test -- --maxWorkers=2 test/field-recordings.test.js` to check the bank inventory, event routing, spatial placement, interruption and cache policy. Add `test/field-lifecycle.test.js` to check cancellations, stale fetches and interrupted decodes. These tests use simulated audio nodes. For a listening check, drive past a stand in chase view, switch to a fixed TV angle for approaching traffic, and compare a wet pass with a dry one. In the cockpit, verify the spotter interrupts a nearby voice and the first tyre warning remains audible. Pause and seek a replay to check for stray calls or passes.

## Placement and priority

- PA voices come from fixed points above grandstands. A spectator reacts near the incident, sometimes joined by a second section across the road. Adjacent stands can share a continuous bed.
- Flag calls follow the flag marshal. Emergency calls can come from a responder at the scene. Older layouts can use the station position. An invalid solo lap cannot trigger a flag call. A driver's condition is announced only after the crowd receives confirmation.
- The nearest two eligible rivals keep their recorded motors as the field changes order. The generated engines retain ignition, shifts, tyres and air. A pass needs closing motion relative to the microphone, a small projected gap and an approaching Doppler shift. Fixed solid track geometry attenuates and darkens the engines.
- Full voice enables trackside speech when the radio and crowd levels are above zero. Other radio modes retain nonverbal reactions. The crowd slider controls all stand and post sounds. The **Other cars** slider controls rival engines and passes. Driver radio interrupts trackside speech, and the new layers recede for a loaded tyre warning.
- Finishing reactions happen at the line, including places outside the podium. A deleted lap cannot trigger a record. A close spectator voices a longer remark only if the camera will stay within earshot. A cut clears the previous approach before checking for another pass.
- Unsupported spoken reports, duplicate takes, unrelated chants, multi-car passes and music are excluded. A single rival cannot trigger the sound of several passing cars.

## Loading

The ten banks total 1,551,618 bytes. A trusted interaction and a running game scene are required before any fetch. Proximity, weather and available rivals determine what loads. One field bank decodes at a time. The full set uses 23.46 MiB at 48 kHz within a 24 MiB cache. Devices reporting at most 2 GiB of memory or requesting reduced data use have a 15 MiB cache and one recorded motor. At high sample rates the mixer skips lower-priority banks to fit the same cap.

If a clip is cold or unavailable, the existing procedural sounds continue. A completed download never replays an old event. A camera jump drops the current sources. Replays retain rival motion without fresh live race announcements. Muting another group leaves still-relevant downloads and decoded banks intact.

## December 28 listening checks

The cabin test also failed on the pre-service build. Its 44.1 kHz left channel measured 0.033 RMS. The direct vehicle gain had depended on the reflection path. Matching the filtered cameras independently brought the cabin up to 0.044 at 44.1 kHz and 0.039 at 48 kHz on ce623a6. The four full-throttle perspectives spanned −17.95 to −17.40 LUFS. The receding car's stand reflection added 1.24 dB. Run [sound regression](../tools/sound-regression.mjs) against the practice server to repeat the worklet, fallback and camera checks.

A masked set of 40 wet and dry ABS trials on the same revision gave 32 correct corners, eight clean controls and 718 ms median warning before gradual lock **with a signal detector**. Human left/right, axle and exact-wheel judgments remain open. See [B.1 and K02](../APEX-QUALITY-SCORECARD.md).

The 41649d8 comparison exposed two false left rear indications during ordinary wet braking. We repeated the same controls at 766d8c3. The underfloor wash in the cabin now reaches both ears while the sharper spray and contact sounds remain directional. With fixed detection thresholds the 45 and 65 m/s sets gave 32/32 corners and no false calls in eight controls, both with and without traffic and radio. Another randomized pair at 43 and 66 m/s gave 32/32 with competing sounds and 30/32 alone. Both isolated misses were right rear classified as right front at 66 m/s. The first measured rise over clean braking preceded gradual lock by a median 704 ms alone and 724 ms with competing sounds. Those are signal measurements. Listeners may miss the cues or hear them later.

## Repeat the grid checks

Build the worker and serve its bundled practice course. With Chrome and the tools dependencies installed, run `node tools/trackside-audio.mjs 8788` from the repository root, using the practice port. Use `--live` in place of the port to check the published course. An optional second argument names a new JSON file. The check opens a fresh browser context per race, mutes speaker output and allows only same-origin GET requests and local object or data URLs. It blocks service workers.

The test follows each download through SHA-256, browser decode and the exact buffer used to start a sound. Two fly-by banks have identical lengths. Timing and file size alone cannot identify the weather. The first two races run dry and wet from eighth on the grid, switching to TV and back to chase. The third race blocks every field bank. The candidate had no field transfer before interaction. It started 24 recorded layers in dry conditions, 21 in rain, and zero after eight simulated download failures while 42 other buffer sources still started. Each successful race decoded 22,678,088 bytes at the browser's sample rate. Counts can vary with the encounter. A start proves scheduling only. Audibility depends on the mix and listener.

## Production on December 28

[Release 178](https://github.com/eric-rolph/serverless-time-trial-racing-game/pull/178) deployed at 20:19 UTC as [0bc9cee](https://github.com/eric-rolph/serverless-time-trial-racing-game/commit/0bc9cee). On rotation 916938 the production check matched 248 source modules after normalizing build paths. It verified all 66 radio, field and model files against the checkout. In the live grid test there were no field downloads before interaction. Dry and wet each decoded eight banks, 22,678,088 bytes in 48 kHz float samples. Camera changes from chase to TV and back completed in all three starts.

| Conditions | Recorded starts | Other buffer starts | Last tick |
| --- | ---: | ---: | ---: |
| Dry | 25 | 43 | 2,601 |
| Wet | 14 | 26 | 2,598 |
| All eight field requests blocked | 0 | 42 | 2,596 |

Nine distinct field IDs started in this sample. The dry race played two fly-by takes. The wet race loaded the appropriate spray bank but never started a close pass from it. A separate bundled wet start did play both wet pass variants. All 35 field IDs and the 42 original radio IDs produced measurable signal under directed conditions at both rates. The inventory has 77 of 1,257 distinct prepared IDs in this release. Keep isolated meters, live starts and actual listener recognition separate.
