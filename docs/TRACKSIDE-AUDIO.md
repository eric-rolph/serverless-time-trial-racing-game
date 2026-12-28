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
| Packaged in the production build | 35 |
| Mapped to events or continuous motion | 35 |
| Individually rendered at 44.1 kHz and 48 kHz | 35 at each rate |
| Produced sound on directed event and motion paths at 48 kHz | 35 |

The last two checks used Chrome's offline Web Audio mixer. A 74-second sequence supplied scripted race events, car motion and listener positions. Each source had a separate measurement after its filter and pan, before the group fader. The sequence was also checked by ear. These counts describe controlled coverage. A driving session can play fewer recordings because of distance, settings, cold loads, radio priority and cooldowns.

Run `npm --prefix worker run test -- --maxWorkers=2 test/field-recordings.test.js` to check the bank inventory, event routing, spatial placement, interruption and cache policy. This test uses simulated audio nodes. For a listening check, drive past a stand in chase view, switch to a fixed TV angle for approaching traffic, and compare a wet pass with a dry one. In the cockpit, verify the spotter interrupts a nearby voice and the first tyre warning remains audible. Pause and seek a replay to check for stray calls or passes.

## Placement and priority

- PA voices come from fixed points above grandstands. A spectator reacts near the incident, sometimes joined by a second section across the road. Adjacent stands can share a continuous bed.
- Flag calls follow the flag marshal. Emergency calls can come from a responder at the scene. Older layouts can use the station position. An invalid solo lap cannot trigger a flag call. A driver's condition is announced only after the crowd receives confirmation.
- The nearest two eligible rivals keep their recorded motors as the field changes order. The generated engines retain ignition, shifts, tyres and air. A pass needs closing motion relative to the microphone, a small projected gap and an approaching Doppler shift. Fixed solid track geometry attenuates and darkens the engines.
- Full voice enables trackside speech when the radio and crowd levels are above zero. Other radio modes retain nonverbal reactions. The crowd slider controls all stand and post sounds. The **Other cars** slider controls rival engines and passes. Driver radio interrupts trackside speech, and the new layers recede for a loaded tyre warning.
- Unsupported spoken reports, duplicate takes, unrelated chants, multi-car passes and music are excluded. A single rival cannot trigger the sound of several passing cars.

## Loading

The ten banks total 1,551,618 bytes. A trusted interaction and a running game scene are required before any fetch. Proximity, weather and available rivals determine what loads. One field bank decodes at a time. The full set uses 23.46 MiB at 48 kHz within a 24 MiB cache. Devices reporting at most 2 GiB of memory or requesting reduced data use have a 15 MiB cache and one recorded motor. At high sample rates the mixer skips lower-priority banks to fit the same cap.

If a clip is cold or unavailable, the existing procedural sounds continue. A completed download never replays an old event. A camera jump drops the current sources. Replays retain rival motion without fresh live race announcements.
