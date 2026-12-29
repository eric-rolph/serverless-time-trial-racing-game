# Audio coverage

Open **Setup → Sound → More → Sound library**. A separate page lets you search the takes by ID, spoken words, role or surface, and download the current coverage CSV. It loads one compressed bank on a play request. Stop, Escape, choosing another take or leaving the tab cancels the preview. The library uses its own volume control and starts silent.

## What the counts mean

| Type | Available to preview | Direct race IDs |
| --- | ---: | ---: |
| Dialogue | 401 | 184 |
| Single effects | 696 | 416 |
| Loops | 158 | 13 |
| Sequences | 2 | 0 |
| Total | 1,257 | 613 |

The [CSV](../worker/public/listen/coverage.csv) covers every prepared ID. The last three fields before the preview bank describe the race edit. All offsets and lengths count frames at 48 kHz. A blank route means no direct mapping in the seven gameplay catalogs. Some recordings contribute to edited cuts under other names. A mapping describes an eligible cue. The car state, listening position, event, preferences, network and voice priority determine what actually plays.

| System | Direct IDs | Additional edits | Trigger checks |
| --- | ---: | ---: | --- |
| [Radio](RACE-RADIO.md) | 49 | 0 | Race control, spotter, tyre advice, repair and strategy |
| [Engineer reports and pit wall](RACE-RADIO.md) | 124 | 0 | Measured intervals, temperature, strategy, service, safety and the chequered flag |
| [Trackside](TRACKSIDE-AUDIO.md) | 35 | 1 | Crowds, booth, posts and passing cars |
| [Surface](SURFACE-AUDIO.md) | 19 | 4 | Dry asphalt, loaded wheels, kerbs, verges, runoff and water |
| [Contact](CONTACT-AUDIO.md) | 18 | 32 | Material, location, force and sustained rubbing |
| [Pit service](PIT-AUDIO.md) | 56 | 0 | Corner timing, drop, gun, wheel, nose and footsteps |
| [Short event recordings](../worker/public/js/event-recordings.js) | 312 | 4 | Visor pull, shift and brake edges, damage, struck objects, race signals and occupied stands |

## Contextual additions

Of the 806 previously unmapped entries, 124 now have radio uses, 35 add variations to service actions, one follows loaded tyres on dry asphalt and two accompany a manual visor pull. The 644 remaining IDs consist of 217 dialogue clips, 280 individual effects, 145 loops and two sequences. Keep them available for audition. A warning without the matching rule, tool noise without a movement or a second motor loop at the wrong load gives the driver misleading feedback.

## Race events

There are 312 short event IDs from the original library across 82 families, plus four new wet lock contacts. A driver will hear a subset in each race. Only the brief attack or reaction plays. The continuous engine, tyre and contact models keep following the simulation. The field mixer alternates its established responses with the new crowd edits at the selected stand.

| Bank | IDs | Example | Load condition |
| --- | ---: | --- | --- |
| Drive | 54 | Gear direction, loaded upshift, high-RPM lift and DRS, visor | Grid or drive with gears, exhaust or in-car road audio enabled |
| Rotors | 64 | Brake pressure, cooling, loaded wheel slip, recovery and water | Driving with tyres or road enabled |
| Damage | 56 | Wheel, wing or mirror separation, blowout and engine damage thresholds | Driving |
| Objects | 68 | 17 different struck objects with four severity levels | Driving |
| Signals | 40 | Countdown, delta, pit and radio boundaries | Grid or drive |
| Stands | 34 | Lead changes, records, gasps and relief | Driving near a circuit with spectators and crowd audio enabled |

The six MP3s total 1,767,696 bytes. Banks warm serially after interaction. Compact devices start with signals, drive and rotors only. The decoded event cache is capped at 8 MiB on that path and 28 MiB otherwise. Data saver skips this layer. A missing slice leaves existing synthesis in place. A download completing after the event never triggers playback.

Three [OpenAI Sound recordings](../tools/foley/README.md) supplement the original pressure and slip edits. Strong line pressure gets a soft carbon rasp, with a hotter variation above 64% normalized heat. Rubber grab requires actual slip on a loaded wheel. Above 35% track wetness a water contact replaces that dry onset, sharing its cooldown. The point sources are encoded in mono and panned at playback. The same six event banks now decode to 27,091,048 bytes at 48 kHz.

Press **O** in cockpit or helmet view during a live lap. A 220 ms wipe carries a brief sound from left to right through the road channel. The two film pulls (`s_tearoff_1` and `s_tearoff_3`) came from the existing library. Above 35% wetness the raspier pull cuts through spray more clearly. Holding O does not repeat the action. Changing views completes the wipe. Muting road audio or missing the drive bank leaves the wipe intact.

When several tyres trigger the same recorded sound in one update, a single attack follows the balance of slip between the two sides. Equal left and right onsets centre the sound, including diagonals. A rear handbrake lock can trigger a chirp without pedal pressure. Recovery counts each recovering tyre equally. These short accents keep their existing cooldowns. The continuous tyre signals still follow each wheel separately.

The six-second [winner response](TRACKSIDE-AUDIO.md#leading-and-winning) is an original OpenAI Sound effect added after the 1,257-entry catalog. Its bank stays separate from the preview library. Time fragments and incident calls still need verified context. Sustained loops need a blend and masking check against physical audio.

The 406 optional preview banks total 86,950,878 bytes. Opening the library fetches the index. No preview MP3 is required to start the game. The largest preview request is below 620 KB. Unconfirmed radio situations, repeated alternatives, full sequences and competing layers stay out of automatic playback. The live mixer keeps its procedural paths and loads selected banks independently.

Six original Signal Arcade music edits sit outside the 1,257. The opening, menu and setup, victory, classification, retirement, optional cinematic replay and credits use scene-specific edits or different sections of the same edit. The countdown, live laps and technical replay stay clear. Serious incident state takes priority over music, including pause and replay. Credits are manually selected. Keep the master files private.

## Recheck

- Run `node tools/advice-check.mjs` to check all 124 full and 76 compact recordings at 16 kHz and assemble three sample answers. `python tools/pack_advice.py` and `python tools/pack_service.py` regenerate these game edits from the local preview banks.
- Run `node tools/visor-check.mjs PORT app-HASH.js` with the bundle named in the practice page. Use `--live` in place of the port for a read-only production check. It checks buffer offsets, key repeat, camera changes, mute and a late load.
- Run `node tools/event-check.mjs` to decode and render the new slices at 44.1, 48 and 96 kHz. The event fixture in `worker/test/event-recordings.test.js` exercises selection, per-wheel panning, budgets and late loads. The bundled race test traces real buffer starts separately.
- Run `python tools/pack_events.py --rotors-only` for wheel edits or `--drive-only` for drive and visor. Omit the flag to rebuild all six banks from the preview library and reviewed source cuts before updating the audit.
- Run `node tools/audition-check.mjs PORT --all` against the practice build. It checks the shipped CSV and index, measures every decoded slice, and exercises the player on a narrow viewport. Use `--live` in place of the port for the published site. Omit `--all` for a small playback sample.
- Run `node tools/sound-regression.mjs PORT` against the unbundled practice server for worklet and fallback checks, pit service, mixer controls, musical transitions and silence. Run `node tools/trackside-audio.mjs PORT report.json --advice` against the bundle for three eight-car starts.
- Run `node tools/contact-review.mjs` and `node tools/surface-review.mjs`, then repeat each with `--fallback`. Keep independent physical listening, long sessions, device checks and actual performance measurements separate from these signal tests.
- Rebuild the optional catalog with `python tools/pack_audition.py PREPARED_DIRECTORY COVERAGE_CSV`. Use the named original coverage audit or a CSV with its original headers. The generator reads the authorized MP3 banks and verifies existing routes against the release source. It excludes raw sources and music masters.
